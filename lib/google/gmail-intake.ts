import "server-only";

import { randomUUID } from "node:crypto";
import type { createClient } from "@/lib/supabase/server";
import { cvReaderKeySet } from "@/lib/ai/cv-reader";
import { readInboxRow } from "@/lib/cv-read";
import { googleAccessToken, googleConfig } from "./server";
import { cvAttachments, emailRef, fromBase64Url, headerOf, intakeQuery, lookFrom, MAX_CV_BYTES, MESSAGE_FIELDS, pickableLabels, senderAddress, type GmailMessage } from "./gmail-intake-core";

// CVs from a Gmail label (migration 26). Open Covaro tabs ask about once a minute
// (components/gmail-ping.tsx); one check at a time for the whole team (intake_sync_state). For each
// person who turned it on, the emails under their label since the last check are looked at, and every
// PDF or Word file attached becomes its own Intake item, then a few are read with the AI. Kept: the file,
// who sent it, the subject, when it came. Never the email's text, which isn't even fetched. Nothing here
// is logged but counts.

type Db = Awaited<ReturnType<typeof createClient>>;

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const LOCK_MS = 2 * 60_000;
const MIN_GAP_MS = 45_000;
const FILES_PER_RUN = 10; // what's left waits for the next run, a minute later
const PAGES = 4; // up to 200 emails per mailbox per check
const READ_PER_RUN = 3;

export type GmailIntakeResult = { skipped?: string; brought: number; read: number; problems: number };

async function gmail(token: string, path: string): Promise<Response | null> {
  return fetch(`${GMAIL}${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
}

/** The labels the signed-in person can pick, read live from their Gmail. */
export async function myGmailLabels(supabase: Db, memberId: string): Promise<{ labels?: { id: string; name: string }[]; error?: string }> {
  const t = await googleAccessToken(supabase, memberId);
  if ("error" in t) return { error: t.error };
  const res = await gmail(t.token, "/labels");
  if (!res?.ok) return { error: res?.status === 403 ? "Gmail said no: connect Google again in Settings and tick every box." : "Couldn't reach Gmail. Try again in a minute." };
  const j = (await res.json().catch(() => ({}))) as { labels?: { id?: string; name?: string; type?: string }[] };
  return { labels: pickableLabels(j.labels) };
}

/** Message ids under the label since a moment, oldest first. Null when Gmail refused (the reason in `error`). */
async function listMessages(token: string, labelId: string, from: Date): Promise<{ ids: string[] } | { error: string }> {
  const ids: string[] = [];
  let page: string | undefined;
  for (let i = 0; i < PAGES; i++) {
    const q = new URLSearchParams({ labelIds: labelId, q: intakeQuery(from), maxResults: "50" });
    if (page) q.set("pageToken", page);
    const res = await gmail(token, `/messages?${q}`);
    if (!res) return { error: "Couldn't reach Gmail." };
    if (res.status === 404 || res.status === 400) return { error: "That Gmail label is gone. Pick another one in Settings." };
    if (!res.ok) return { error: `Gmail answered ${res.status}.` };
    const j = (await res.json().catch(() => ({}))) as { messages?: { id?: string }[]; nextPageToken?: string };
    ids.push(...(j.messages ?? []).map((m) => m.id).filter((x): x is string => !!x));
    page = j.nextPageToken;
    if (!page) break;
  }
  return { ids: ids.reverse() };
}

export async function syncGmailIntake(supabase: Db, opts: { force?: boolean } = {}): Promise<GmailIntakeResult> {
  const none = (skipped: string): GmailIntakeResult => ({ skipped, brought: 0, read: 0, problems: 0 });
  if (!googleConfig()) return none("not-set-up");
  const { data: conns, error: connErr } = await supabase
    .from("google_connections")
    .select("member_id, google_email, gmail_label_id, gmail_label_name, gmail_since")
    .eq("gmail_intake", true)
    .eq("status", "connected");
  if (connErr) return none("not-ready");
  const result: GmailIntakeResult = { brought: 0, read: 0, problems: 0 };

  if (conns?.length) {
    // One check at a time for the whole team, at most every 45 seconds (10 when someone presses Check now).
    const now = Date.now();
    const gap = opts.force ? 10_000 : MIN_GAP_MS;
    const { data: claimed } = await supabase
      .from("intake_sync_state")
      .update({ running_until: new Date(now + LOCK_MS).toISOString() })
      .eq("id", true)
      .lt("running_until", new Date(now).toISOString())
      .or(`last_run_at.is.null,last_run_at.lt.${new Date(now - gap).toISOString()}`)
      .select("id");
    if (!claimed?.length) return { ...none("recent") };

    try {
      const { data: states } = await supabase.from("gmail_intake_state").select("member_id, checked_at, seen_ids, brought_in").in("member_id", conns.map((c) => c.member_id));
      const stateOf = new Map((states ?? []).map((s) => [s.member_id, s]));
      let budget = FILES_PER_RUN;

      for (const c of conns) {
        if (!c.gmail_label_id || !c.gmail_since) continue;
        const state = stateOf.get(c.member_id);
        const seen = new Set(state?.seen_ids ?? []);
        let brought = 0;
        let lastError: string | null = null;
        let finished = false;
        const t = await googleAccessToken(supabase, c.member_id);
        if ("error" in t) lastError = t.error;
        else {
          const from = lookFrom(new Date(c.gmail_since), state?.checked_at ? new Date(state.checked_at) : null);
          const list = await listMessages(t.token, c.gmail_label_id, from);
          if ("error" in list) lastError = list.error;
          else {
            const fresh = list.ids.filter((id) => !seen.has(id));
            // Anything already in Intake (an earlier run that stopped half-way) isn't fetched again.
            const { data: done } = fresh.length
              ? await supabase.from("cv_inbox").select("email_message_id").in("email_message_id", fresh.slice(0, 200))
              : { data: [] as { email_message_id: string | null }[] };
            const already = new Set((done ?? []).map((d) => d.email_message_id));
            finished = true;
            for (const id of fresh) {
              if (already.has(id)) {
                seen.add(id);
                continue;
              }
              if (budget <= 0) {
                finished = false;
                break;
              }
              const res = await gmail(t.token, `/messages/${id}?format=full&fields=${encodeURIComponent(MESSAGE_FIELDS)}`);
              if (!res?.ok) {
                lastError = "Gmail didn't send one of the emails; it'll be tried again.";
                finished = false;
                continue;
              }
              const msg = (await res.json().catch(() => null)) as GmailMessage | null;
              const files = cvAttachments(msg);
              let allIn = true;
              for (const f of files) {
                if (budget <= 0) {
                  allIn = false;
                  break;
                }
                const ref = emailRef(id, f.partId);
                const a = await gmail(t.token, `/messages/${id}/attachments/${encodeURIComponent(f.attachmentId)}`);
                const j = a?.ok ? ((await a.json().catch(() => null)) as { data?: string } | null) : null;
                const bytes = j?.data ? fromBase64Url(j.data) : null;
                if (!bytes || bytes.byteLength > MAX_CV_BYTES) {
                  allIn = false;
                  continue;
                }
                const path = `inbox/${randomUUID()}.${f.ext}`;
                const up = await supabase.storage.from("candidate-files").upload(path, bytes, { contentType: f.mime });
                if (up.error) {
                  allIn = false;
                  continue;
                }
                const { error } = await supabase.from("cv_inbox").insert({
                  file_path: path,
                  file_name: f.fileName,
                  mime_type: f.mime,
                  source: "email",
                  uploaded_by: c.member_id,
                  email_ref: ref,
                  email_message_id: id,
                  email_thread_id: msg?.threadId ?? null,
                  email_from: senderAddress(headerOf(msg, "From")),
                  email_subject: headerOf(msg, "Subject")?.slice(0, 300) ?? null,
                  email_received_at: msg?.internalDate ? new Date(Number(msg.internalDate)).toISOString() : null,
                });
                // A duplicate ref means it's already in Intake: that's fine too.
                if (error && !/duplicate key/i.test(error.message)) {
                  allIn = false;
                  continue;
                }
                if (!error) {
                  brought++;
                  budget--;
                }
              }
              if (allIn) seen.add(id);
              else finished = false;
            }
          }
        }
        result.brought += brought;
        if (lastError) result.problems++;
        await supabase.from("gmail_intake_state").upsert(
          {
            member_id: c.member_id,
            // Only a check that got through everything moves the start of the next one.
            checked_at: finished && !lastError ? new Date(now).toISOString() : (state?.checked_at ?? null),
            seen_ids: [...seen].slice(-300),
            brought_in: (state?.brought_in ?? 0) + brought,
            last_error: lastError?.slice(0, 300) ?? null,
          },
          { onConflict: "member_id" },
        );
      }
    } finally {
      const done = new Date().toISOString();
      await supabase.from("intake_sync_state").update({ running_until: done, last_run_at: done }).eq("id", true);
    }
  }

  // Read a few that came by email and haven't been read, when the firm has AI reading on.
  const { data: settings } = await supabase.from("settings").select("ai_cv_reading").eq("id", true).maybeSingle();
  if (settings?.ai_cv_reading && cvReaderKeySet()) {
    const { data: waiting } = await supabase.from("cv_inbox").select("id").eq("source", "email").eq("status", "uploaded").order("created_at").limit(READ_PER_RUN);
    const outcomes = await Promise.all((waiting ?? []).map((w) => readInboxRow(supabase, w.id)));
    result.read = outcomes.filter((o) => o.ok).length;
  }
  if (!conns?.length && !result.read) return none("nobody");
  return result;
}

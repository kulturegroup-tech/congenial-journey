"use server";

import { refreshAll } from "@/lib/refresh";
import { createClient } from "@/lib/supabase/server";
import { dbError } from "@/lib/forms";
import { fileInboxCv, isLinkedinSource } from "@/lib/cv-inbox";
import type { CvExtract } from "@/lib/cv-extract";
import { profileUrl, tidyPaste } from "@/lib/linkedin";

const OK_EXT = /\.(pdf|docx|doc)$/i;

/**
 * Puts files already uploaded to candidate-files/inbox/ into the inbox. Returns their inbox ids in the
 * same order (null if refused). A LinkedIn profile saved with LinkedIn's Save to PDF comes in with
 * source "linkedin_pdf" and, when known, the profile address it was saved from.
 */
export async function addToInbox(
  files: { path: string; name: string; mime: string | null }[],
  from?: { source: "linkedin_pdf"; profileUrl?: string | null },
): Promise<{ ids?: (string | null)[]; error?: string }> {
  const linkedin = from?.source === "linkedin_pdf";
  const profile = linkedin ? profileUrl(from?.profileUrl) : null;
  const rows = files
    .filter((f) => /^inbox\/[0-9a-f-]{36}\.(pdf|docx|doc)$/i.test(f.path) && (linkedin ? /\.pdf$/i.test(f.name) : OK_EXT.test(f.name)))
    .map((f) => ({
      file_path: f.path,
      file_name: f.name.slice(0, 200),
      mime_type: f.mime || null,
      ...(linkedin ? { source: "linkedin_pdf", profile_url: profile } : {}),
    }));
  if (!rows.length) return { error: linkedin ? "LinkedIn's Save to PDF gives a PDF: drop that file here." : "No PDF or Word files to add." };
  const supabase = await createClient();
  const { data, error } = await supabase.from("cv_inbox").insert(rows).select("id, file_path");
  if (error || !data) return { error: dbError(error) };
  const byPath = new Map(data.map((r) => [r.file_path, r.id]));
  refreshAll();
  return { ids: files.map((f) => byPath.get(f.path) ?? null) };
}

/**
 * A LinkedIn profile someone copied and pasted. The text goes into private storage like any CV, and into
 * the inbox to be read; nothing is fetched from LinkedIn. Returns the inbox id, ready for /api/cv-inbox/read.
 */
export async function addPastedProfile(input: { text: string; profileUrl?: string | null }): Promise<{ id?: string; error?: string }> {
  const tidy = tidyPaste(typeof input?.text === "string" ? input.text : "");
  if ("error" in tidy) return { error: tidy.error };
  const profile = profileUrl(input.profileUrl);
  const slug = profile?.split("/in/")[1];
  const supabase = await createClient();
  const path = `inbox/${crypto.randomUUID()}.txt`;
  const { error: up } = await supabase.storage
    .from("candidate-files")
    .upload(path, new Blob([tidy.text], { type: "text/plain;charset=utf-8" }), { contentType: "text/plain;charset=utf-8" });
  if (up) return { error: "Couldn't keep the pasted profile. Check the internet and try again." };
  const { data, error } = await supabase
    .from("cv_inbox")
    .insert({
      file_path: path,
      file_name: `LinkedIn profile${slug ? ` (${decodeURIComponent(slug).slice(0, 80)})` : ""}, pasted.txt`,
      mime_type: "text/plain",
      source: "linkedin_paste",
      profile_url: profile,
    })
    .select("id")
    .single();
  if (error || !data) return { error: dbError(error) };
  refreshAll();
  return { id: data.id };
}

export type ProfileCheck = {
  url: string;
  match: { id: string; full_name: string; current_firm: string | null; pqe_today: number | null; owner_id: string | null; last_called_at: string | null; in_play: number } | null;
};

/** "Do we have this person?" from a LinkedIn address alone: the extension's first question. */
export async function checkProfile(raw: string): Promise<{ check?: ProfileCheck; error?: string }> {
  const url = profileUrl(raw);
  if (!url) return { error: "That isn't a LinkedIn profile address (linkedin.com/in/…)." };
  const slug = url.split("/in/")[1];
  const supabase = await createClient();
  const { data: c, error } = await supabase
    .from("v_candidates")
    .select("id, full_name, current_firm, pqe_today, owner_id, last_called_at")
    .eq("linkedin_slug", slug)
    .maybeSingle();
  if (error) return { error: dbError(error) };
  if (!c?.id) return { check: { url, match: null } };
  const { count } = await supabase.from("pipeline_entries").select("id", { count: "exact", head: true }).eq("candidate_id", c.id).is("exited_at", null);
  return {
    check: {
      url,
      match: {
        id: c.id,
        full_name: c.full_name ?? "",
        current_firm: c.current_firm,
        pqe_today: c.pqe_today,
        owner_id: c.owner_id,
        last_called_at: c.last_called_at,
        in_play: count ?? 0,
      },
    },
  };
}

/** Takes a CV out of the inbox without creating anyone. The file stays in storage; an admin can clear it. */
export async function discardInboxCv(id: string) {
  const supabase = await createClient();
  const { error } = await supabase.from("cv_inbox").update({ status: "discarded" }).eq("id", id).neq("status", "saved");
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true };
}

/** Puts a discarded CV back in the inbox (the Undo on the toast). */
export async function restoreInboxCv(id: string) {
  const supabase = await createClient();
  const { data } = await supabase.from("cv_inbox").select("extracted").eq("id", id).maybeSingle();
  const { error } = await supabase.from("cv_inbox").update({ status: data?.extracted ? "ready" : "uploaded" }).eq("id", id).eq("status", "discarded");
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true };
}

/**
 * The CV belongs to someone we already have: file it as their next CV, add any new phone or email
 * from it, and keep its highlights if they have none yet. Nothing they already have is overwritten.
 * A LinkedIn profile isn't filed (it isn't a CV); it adds their LinkedIn address if they have none.
 */
export async function attachInboxCv(inboxId: string, candidateId: string): Promise<{ ok?: boolean; error?: string; id?: string }> {
  const supabase = await createClient();
  const [{ data: row }, { data: cand }] = await Promise.all([
    supabase.from("cv_inbox").select("extracted, source, profile_url").eq("id", inboxId).maybeSingle(),
    supabase.from("candidates").select("id, highlights, linkedin_url").eq("id", candidateId).maybeSingle(),
  ]);
  if (!cand) return { error: "That candidate isn't there any more." };
  const x = (row?.extracted ?? null) as Partial<CvExtract> | null;

  const err = await fileInboxCv(supabase, inboxId, candidateId);
  if (err) return { error: err };

  if (x?.phones?.length) {
    const { data: phones } = await supabase.rpc("normalize_phones", { raw: x.phones.join(", ") });
    if (phones?.length)
      await supabase
        .from("candidate_phones")
        .upsert(phones.map((phone) => ({ candidate_id: candidateId, phone, raw: x.phones!.join(", "), source: "cv" as const })), { onConflict: "phone", ignoreDuplicates: true });
  }
  if (x?.emails?.length)
    await supabase
      .from("candidate_emails")
      .upsert(x.emails.map((email) => ({ candidate_id: candidateId, email })), { onConflict: "email", ignoreDuplicates: true });
  if (!cand.highlights && x?.highlights?.length) await supabase.from("candidates").update({ highlights: x.highlights.join("\n") }).eq("id", candidateId);
  // Best effort: if someone else already has this address, the duplicate check showed them too.
  if (isLinkedinSource(row?.source) && row?.profile_url && !cand.linkedin_url)
    await supabase.from("candidates").update({ linkedin_url: row.profile_url }).eq("id", candidateId);

  refreshAll();
  return { ok: true, id: candidateId };
}

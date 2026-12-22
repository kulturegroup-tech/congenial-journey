"use server";

import { refreshAll } from "@/lib/refresh";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { createClient } from "@/lib/supabase/server";
import { googleConfig, originFromHeaders } from "@/lib/google/server";
import { sendShareEmail, shareEmailProblem, type ShareEmail, type ShareEmailResult } from "@/lib/share-email";
import { all, dbError, moneyProblem, monthlyToAnnual, num, text, type ActionState } from "@/lib/forms";
import { formatDate } from "@/lib/format";
import { listNote, MAX_LIST_PEOPLE, profileUrl, type ListKind } from "@/lib/linkedin-list";
import type { Database } from "@/lib/database.types";

type Stage = Database["public"]["Enums"]["pipeline_stage"];
type Status = Database["public"]["Enums"]["mandate_status"];
type Channel = Database["public"]["Enums"]["share_channel"];
type RoleCategory = Database["public"]["Enums"]["role_category"];

async function me() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  return { supabase, userId: (data?.claims?.sub as string | undefined) ?? null };
}

/** Create or update a mandate. Creating one (or setting it back to active) runs re-engagement in the database. */
export async function saveMandate(_: ActionState, fd: FormData): Promise<ActionState> {
  const { supabase, userId } = await me();
  const id = text(fd, "id");
  const clientId = text(fd, "client_id");
  const title = text(fd, "title");
  if (!clientId) return { error: "Pick the client." };
  if (!title) return { error: "Give the mandate a title, e.g. “TMT associate”." };
  const pqeMin = num(fd, "pqe_min");
  const pqeMax = num(fd, "pqe_max");
  if (pqeMin != null && pqeMax != null && pqeMin > pqeMax) return { error: "PQE “from” is more than “to”." };

  const row = {
    client_id: clientId,
    title,
    role_category: (text(fd, "role_category") ?? "legal") as RoleCategory,
    // All the areas picked, in order; the database keeps practice_area as the first.
    practice_areas: all(fd, "practice_areas"),
    // The client's contacts this role is with; the database checks they belong to this client.
    contact_ids: all(fd, "contact_ids"),
    pqe_min: pqeMin,
    pqe_max: pqeMax,
    grade_label: text(fd, "grade_label"),
    city: text(fd, "city"),
    headcount: num(fd, "headcount") ?? 1,
    received_on: text(fd, "received_on") ?? undefined,
    owner_id: text(fd, "owner_id") ?? userId,
    team_size: text(fd, "team_size"),
    team_structure: text(fd, "team_structure"),
    client_profile: text(fd, "client_profile"),
    work_profile: text(fd, "work_profile"),
    soft_points: text(fd, "soft_points"),
    pain_points: text(fd, "pain_points"),
    research_notes: text(fd, "research_notes"),
  };

  const res = id
    ? await supabase.from("mandates").update(row).eq("id", id).select("id").single()
    : await supabase.from("mandates").insert(row).select("id").single();
  if (res.error || !res.data) return { error: dbError(res.error) };
  refreshAll();
  redirect(`/mandates/${res.data.id}`);
}

export async function setMandateStatus(id: string, status: Status) {
  const { supabase } = await me();
  const { error } = await supabase.from("mandates").update({ status }).eq("id", id);
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true };
}

/** Move a pipeline entry. Moving to “CV shared” or later is refused until a share is logged. */
export async function moveStage(entryId: string, stage: Stage) {
  const { supabase } = await me();
  const { error } = await supabase.from("pipeline_entries").update({ stage }).eq("id", entryId);
  if (error) {
    if (error.message.includes("Log the CV share first")) return { error: "Share the CV first: use “Share CV” on the card. It runs the duplicate check.", needsShare: true };
    return { error: dbError(error) };
  }
  refreshAll();
  return { ok: true };
}

export async function exitEntry(_: ActionState, fd: FormData): Promise<ActionState> {
  const { supabase } = await me();
  const reason = text(fd, "exit_reason");
  if (!reason) return { error: "Pick a reason." };
  const followUp = text(fd, "follow_up_on");
  if (reason === "asked_for_time" && !followUp) return { error: "When should we follow up? Pick a date." };
  const { error } = await supabase
    .from("pipeline_entries")
    .update({ exit_reason: reason, exit_note: text(fd, "exit_note"), follow_up_on: followUp })
    .eq("id", text(fd, "entry_id")!);
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true };
}

export async function reopenEntry(entryId: string) {
  const { supabase } = await me();
  const { error } = await supabase.from("pipeline_entries").update({ exit_reason: null, exit_note: null, follow_up_on: null }).eq("id", entryId);
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true };
}

/** Put past candidates on this mandate (from the suggestions). Returns the new entries so the add can be undone. */
export async function addCandidates(mandateId: string, candidateIds: string[]): Promise<{ ok?: boolean; error?: string; added?: string[] }> {
  const { supabase, userId } = await me();
  if (!candidateIds.length) return { error: "Pick at least one person." };
  const { data, error } = await supabase
    .from("pipeline_entries")
    .upsert(
      candidateIds.map((c) => ({ candidate_id: c, mandate_id: mandateId, stage: "mapped" as const })),
      { onConflict: "candidate_id,mandate_id", ignoreDuplicates: true },
    )
    .select("id");
  if (error) return { error: dbError(error) };
  // Their suggestions for this mandate are now handled.
  if (userId) {
    await supabase
      .from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("mandate_id", mandateId)
      .in("candidate_id", candidateIds)
      .is("read_at", null);
  }
  refreshAll();
  return { ok: true, added: (data ?? []).map((r) => r.id) };
}

/** Undo a bulk add, if nothing has happened to those entries yet. */
export async function undoAdds(entryIds: string[]) {
  const { supabase } = await me();
  const { data, error } = await supabase.rpc("undo_pipeline_adds", { p_ids: entryIds });
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true, removed: data ?? 0 };
}

/** Someone ticked in a pasted LinkedIn list: a person already here (candidate_id), or someone new. */
export type ListPick = {
  candidate_id: string | null;
  name: string;
  url: string | null;
  headline: string | null;
  designation: string | null;
  firm: string | null;
  city: string | null;
  comment: string | null;
  emails: string[];
  phones: string[];
  pqe_years: number | null;
  practice_areas: string[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const short = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 120)).slice(0, max) : []);

/**
 * Adds the people ticked in a pasted LinkedIn list: new ones become candidates (LinkedIn outreach,
 * owned by whoever adds them), known ones get what was missing, and with a mandate everyone goes on it
 * at Yet to speak. Each gets a note saying where they came from and what they wrote. Returns what Undo
 * needs: the new entries and the people this add created.
 */
export async function addPeopleFromList(
  mandateId: string | null,
  kind: ListKind,
  picks: ListPick[],
): Promise<{ error?: string; created?: string[]; entries?: string[]; count?: number }> {
  const { supabase } = await me();
  if (!Array.isArray(picks) || !picks.length) return { error: "Tick at least one person." };
  if (picks.length > MAX_LIST_PEOPLE) return { error: `At most ${MAX_LIST_PEOPLE} people at a time.` };
  if (mandateId !== null && !UUID.test(mandateId)) return { error: "That mandate isn't right. Reload the page." };
  const on = formatDate(new Date());
  const people = picks.map((p) => {
    const known = typeof p.candidate_id === "string" && UUID.test(p.candidate_id) ? p.candidate_id : null;
    const comment = short(p.comment, 300);
    const headline = short(p.headline, 200);
    return {
      candidate_id: known,
      name: short(p.name, 120),
      linkedin_url: profileUrl(p.url),
      designation: short(p.designation, 120),
      firm: short(p.firm, 120),
      city: short(p.city, 60),
      emails: strings(p.emails, 4),
      phones: strings(p.phones, 3),
      pqe_years: typeof p.pqe_years === "number" && Number.isFinite(p.pqe_years) ? p.pqe_years : null,
      // Someone already here only gets a note when they wrote something.
      note: !known || comment ? listNote({ comment, headline }, kind === "search_results" || kind === "post_comments" ? kind : "other", on) : null,
    };
  });
  const { data, error } = await supabase.rpc("add_people_from_list", { p_mandate: mandateId, p_people: people });
  if (error) return { error: dbError(error) };
  const r = (data ?? {}) as { people?: { idx: number; candidate_id: string; created: boolean }[]; entries?: string[] };
  // The practice their headline named, for anyone with none on file: it's what Recall matches on.
  const byAreas = new Map<string, string[]>();
  for (const x of r.people ?? []) {
    const areas = strings(picks[x.idx]?.practice_areas, 2);
    if (areas.length) byAreas.set(JSON.stringify(areas), [...(byAreas.get(JSON.stringify(areas)) ?? []), x.candidate_id]);
  }
  if (byAreas.size) {
    const { data: own } = await supabase.from("practice_areas").select("name").eq("active", true);
    const names = new Set((own ?? []).map((x) => x.name));
    await Promise.all(
      [...byAreas].map(([key, ids]) => {
        const areas = (JSON.parse(key) as string[]).filter((x) => names.has(x));
        return areas.length ? supabase.from("candidates").update({ practice_areas: areas }).in("id", ids).filter("practice_areas", "eq", "{}") : null;
      }),
    );
  }
  refreshAll();
  return { created: (r.people ?? []).filter((x) => x.created).map((x) => x.candidate_id), entries: r.entries ?? [], count: r.people?.length ?? 0 };
}

/** Undo of a list add, within 15 minutes: off the mandate, and the people it created removed. */
export async function undoPeopleFromList(entries: string[], created: string[]) {
  const { supabase } = await me();
  const { data, error } = await supabase.rpc("undo_list_adds", { p_entries: entries.filter((x) => UUID.test(x)), p_candidates: created.filter((x) => UUID.test(x)) });
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true, removed: data ?? 0 };
}

/** Recall's "Not a fit": this person won't be suggested for this mandate again, to anyone. false undoes it. */
export async function setNotAFit(mandateId: string, candidateId: string, notAFit = true) {
  const { supabase } = await me();
  if (!UUID.test(mandateId) || !UUID.test(candidateId)) return { error: "That suggestion isn't right. Reload the page." };
  const { error } = await supabase.rpc("set_recall_dismissal", { p_mandate: mandateId, p_candidate: candidateId, p_not_a_fit: notAFit });
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true };
}

/** "Not now" on a suggestion: hides it for me. */
export async function dismissSuggestions(mandateId: string, candidateIds?: string[]) {
  const { supabase, userId } = await me();
  if (!userId) return { error: "Not signed in." };
  let q = supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("recipient_id", userId).eq("mandate_id", mandateId).is("read_at", null);
  if (candidateIds?.length) q = q.in("candidate_id", candidateIds);
  const { error } = await q;
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true };
}

/** When the interview, assignment or final round is (shows on the calendar). */
export async function setInterviewAt(entryId: string, when: string | null) {
  const { supabase } = await me();
  const { error } = await supabase
    .from("pipeline_entries")
    .update({ interview_at: when ? new Date(`${when}:00+05:30`).toISOString() : null })
    .eq("id", entryId);
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true };
}

export type Finding = { rule: string; blocking: boolean; detail: string; seen_on: string | null };

/** Everything the share dialog needs, read when it opens. */
export async function shareContext(entryId: string) {
  const { supabase, userId } = await me();
  const { data: e } = await supabase
    .from("pipeline_entries")
    .select("id, candidate_id, mandate_id, mandates(title, city, client_id, contact_ids, clients(display_name))")
    .eq("id", entryId)
    .single();
  if (!e || !e.mandates) return { error: "Pipeline entry not found." };
  const clientId = e.mandates.client_id;
  const [cand, files, dup, contacts, agreement, settings, extra, sharer] = await Promise.all([
    supabase
      .from("v_candidates")
      .select("full_name, designation, current_firm, pqe_today, current_ctc, expected_ctc, notice_period_days, current_city, practice_areas")
      .eq("id", e.candidate_id)
      .single(),
    supabase.from("candidate_files").select("id, file_name, mime_type, storage_path, version, created_at").eq("candidate_id", e.candidate_id).order("version", { ascending: false }),
    supabase.rpc("check_duplicate", { p_candidate: e.candidate_id, p_client: clientId, p_exclude_entry: entryId }),
    supabase.from("client_contacts").select("id, name, role, email, phone, copy_on_shares").eq("client_id", clientId).order("name"),
    supabase
      .from("agreements")
      .select("requires_portal, portal_name, copy_ta_on_partner_shares, resume_validity_months, cooling_off_months")
      .eq("client_id", clientId)
      .order("starts_on", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase.from("settings").select("firm_name, logo_path").eq("id", true).maybeSingle(),
    // For the cover page: the candidate's highlights, and who is sharing.
    supabase.from("candidates").select("highlights").eq("id", e.candidate_id).maybeSingle(),
    userId ? supabase.from("team_members").select("full_name").eq("id", userId).maybeSingle() : null,
  ]);
  // Whether this person can send the share straight from their own Gmail.
  const { data: google } = userId ? await supabase.from("google_connections").select("google_email, status").eq("member_id", userId).maybeSingle() : { data: null };
  return {
    firm: settings.data?.firm_name ?? null,
    logoPath: settings.data?.logo_path ?? null,
    highlights: extra.data?.highlights ?? null,
    sharer: sharer?.data?.full_name ?? null,
    candidate: cand.data,
    mandate: { title: e.mandates.title, city: e.mandates.city, client: e.mandates.clients?.display_name ?? "" },
    files: files.data ?? [],
    findings: (dup.data ?? []) as Finding[],
    contacts: contacts.data ?? [],
    mandateContacts: e.mandates.contact_ids ?? [],
    agreement: agreement.data,
    gmail: {
      ready: !!googleConfig(),
      email: google?.status === "connected" ? google.google_email : null,
      broken: google?.status === "broken",
    },
  };
}

export type ShareState = { ok?: boolean; error?: string; blocked?: Finding[]; shareId?: string; validUntil?: string; email?: ShareEmailResult } | null;

const shareEmailFrom = (fd: FormData): ShareEmail => ({
  to: text(fd, "to_email") ?? "",
  cc: text(fd, "cc_email") ?? "",
  subject: text(fd, "subject") ?? "",
  note: String(fd.get("note") ?? ""),
  cover: fd.get("cover") === "on",
  withMoney: fd.get("with_money") === "on",
});

const actionOrigin = async () => originFromHeaders(await headers());

/**
 * Log a CV share. The database re-runs the duplicate check and refuses without an override reason.
 * With "Send from my Gmail" ticked, the email then goes from the sharer's own Gmail with the CV attached.
 */
export async function shareCv(_: ShareState, fd: FormData): Promise<ShareState> {
  const { supabase, userId } = await me();
  const channels = all(fd, "channels") as Channel[];
  if (!channels.length) return { error: "Pick at least one channel." };
  const viaGmail = fd.get("send_gmail") === "on";
  const mail = shareEmailFrom(fd);
  if (viaGmail) {
    // Checked before logging, so a typo in an address doesn't leave a share logged but unsent.
    if (!channels.includes("email")) return { error: "Tick Email to send it from Gmail." };
    if (!text(fd, "cv_file_id")) return { error: "There's no CV to attach. Upload it on their profile first, or untick “Send from my Gmail”." };
    const problem = shareEmailProblem(mail);
    if (problem) return { error: problem };
  }
  const { data, error } = await supabase
    .from("cv_shares")
    .insert({
      pipeline_entry_id: text(fd, "entry_id")!,
      channels,
      recipients: text(fd, "recipients"),
      cv_file_id: text(fd, "cv_file_id"),
      override_reason: text(fd, "override_reason"),
      shared_by: userId!,
      // Filled by the database trigger from the pipeline entry and agreement.
      candidate_id: "00000000-0000-0000-0000-000000000000",
      client_id: "00000000-0000-0000-0000-000000000000",
      mandate_id: "00000000-0000-0000-0000-000000000000",
      valid_until: "2000-01-01",
    })
    .select("id, valid_until")
    .single();
  if (error) {
    if (error.message === "DUPLICATE_BLOCKED") {
      let findings: Finding[] = [];
      try {
        findings = JSON.parse(error.details ?? "[]");
      } catch {}
      return { blocked: findings };
    }
    return { error: dbError(error) };
  }
  refreshAll();
  if (!viaGmail) return { ok: true, shareId: data.id, validUntil: data.valid_until };
  const email = await sendShareEmail(supabase, userId!, data.id, mail, await actionOrigin());
  return { ok: true, shareId: data.id, validUntil: data.valid_until, email };
}

/** "Try again" after a Gmail send that didn't go. The share is already logged. */
export async function resendShareEmail(shareId: string, mail: ShareEmail): Promise<ShareEmailResult> {
  const { supabase, userId } = await me();
  if (!userId) return { sent: false, error: "Sign in again, then try." };
  const r = await sendShareEmail(supabase, userId, shareId, mail, await actionOrigin());
  refreshAll();
  return r;
}

/** Offer accepted (or already joined): the fee % and replacement window come from the agreement. */
export async function recordPlacement(_: ActionState, fd: FormData): Promise<ActionState> {
  const { supabase } = await me();
  const badMoney = moneyProblem(fd, { monthly_fixed_salary: "Monthly fixed salary" });
  if (badMoney) return { error: badMoney };
  const salary = monthlyToAnnual(fd, "monthly_fixed_salary");
  if (!salary) return { error: "Enter the monthly fixed salary (no bonus or ESOPs)." };
  const joining = text(fd, "joining_date");
  const joined = fd.get("joined") === "on";
  if (joined && !joining) return { error: "Enter the joining date." };
  const entryId = text(fd, "entry_id")!;
  const { error } = await supabase.from("placements").insert({
    pipeline_entry_id: entryId,
    offer_accepted_on: text(fd, "offer_accepted_on"),
    joining_date: joining,
    annual_fixed_salary: salary,
    fee_percent: num(fd, "fee_percent"),
    status: joined ? "joined" : "offer_accepted",
    // Filled by the database trigger from the pipeline entry.
    candidate_id: "00000000-0000-0000-0000-000000000000",
    client_id: "00000000-0000-0000-0000-000000000000",
    mandate_id: "00000000-0000-0000-0000-000000000000",
  });
  if (error) return { error: dbError(error) };
  if (!joined) {
    const target: Stage = joining ? "doj_fixed" : "documents";
    const { data: e } = await supabase.from("pipeline_entries").select("stage").eq("id", entryId).single();
    const order = ["offer", "documents", "doj_fixed", "joined"];
    if (e && order.indexOf(e.stage) < order.indexOf(target)) await supabase.from("pipeline_entries").update({ stage: target }).eq("id", entryId);
  }
  refreshAll();
  return { ok: true, message: joined ? "Placement recorded as joined. Raise the invoice from Billing." : "Offer recorded." };
}

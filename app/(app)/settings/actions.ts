"use server";

import { refreshAll } from "@/lib/refresh";
import { BRAND_NAME, BRAND_SHORT } from "@/lib/brand";
import { createClient } from "@/lib/supabase/server";
import { bool, dbError, num, text, type ActionState } from "@/lib/forms";

/** Admin adds a member (or updates one). A new member needs a PIN; Google users can be added without one. */
export async function saveMember(_: ActionState, fd: FormData): Promise<ActionState> {
  const supabase = await createClient();
  const email = text(fd, "email");
  const name = text(fd, "full_name");
  const pin = text(fd, "pin");
  if (!email || !name) return { error: "Enter a name and email." };
  const { error } = await supabase.rpc("admin_upsert_member", {
    p_email: email,
    p_full_name: name,
    p_pin: pin ?? undefined,
    p_is_admin: bool(fd, "is_admin"),
  });
  if (error) return { error: error.message === "Set a PIN for a new member" ? "New members need a PIN (6–12 digits) to sign in." : error.message };
  refreshAll();
  return { ok: true, message: pin ? `Saved. ${name} signs in with ${email} and the PIN you set.` : "Saved." };
}

export async function setMemberActive(id: string, active: boolean) {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (claims?.claims?.sub === id && !active) return { error: "You can't deactivate yourself." };
  const { error, count } = await supabase.from("team_members").update({ active }, { count: "exact" }).eq("id", id);
  if (error) return { error: dbError(error) };
  if (!count) return { error: "Only an admin can change the team." };
  refreshAll();
  return { ok: true };
}

/** Anyone can change their own PIN. */
export async function changeMyPin(_: ActionState, fd: FormData): Promise<ActionState> {
  const pin = text(fd, "pin");
  if (!pin || !/^[0-9]{6,12}$/.test(pin)) return { error: "PIN must be 6 to 12 digits." };
  if (pin !== text(fd, "pin2")) return { error: "The two PINs don't match." };
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: pin });
  if (error) return { error: error.message };
  return { ok: true, message: "PIN changed. Use it next time you sign in." };
}

export async function saveFirmSettings(_: ActionState, fd: FormData): Promise<ActionState> {
  const supabase = await createClient();
  const gstin = text(fd, "gstin")?.toUpperCase().replace(/\s/g, "") ?? null;
  if (gstin && !/^[0-9]{2}[A-Z0-9]{13}$/.test(gstin)) return { error: "GSTIN should be 15 characters and start with the 2-digit state code." };
  const target = num(fd, "monthly_joining_target");
  const values = {
    // The firm's own state (first two digits of its GSTIN) decides the tax split on invoices:
    // a client in the same state pays CGST + SGST, anyone else IGST.
    ...(gstin ? { home_state_code: gstin.slice(0, 2) } : {}),
    firm_name: text(fd, "firm_name") ?? BRAND_NAME,
    address: text(fd, "address"),
    gstin,
    bank_details: text(fd, "bank_details"),
    invoice_prefix: text(fd, "invoice_prefix") ?? BRAND_SHORT,
    next_invoice_serial: num(fd, "next_invoice_serial") ?? 1,
    gst_rate: num(fd, "gst_rate") ?? 18,
    sac_code: text(fd, "sac_code") ?? "9985",
    stale_after_working_days: num(fd, "stale_after_working_days") ?? 5,
    default_cooling_off_months: num(fd, "default_cooling_off_months") ?? 6,
    default_resume_validity_months: num(fd, "default_resume_validity_months") ?? 12,
    updated_at: new Date().toISOString(),
  };
  const save = (v: typeof values & { monthly_joining_target?: number }) => supabase.from("settings").update(v, { count: "exact" }).eq("id", true);
  let { error, count } = await save(target != null ? { ...values, monthly_joining_target: target } : values);
  // Until the monthly-target column exists (migration 7), save everything else rather than nothing.
  let note = "";
  if (error?.code === "PGRST204" && error.message.includes("monthly_joining_target")) {
    ({ error, count } = await save(values));
    note = " The monthly target will save once the database update is applied.";
  }
  if (error) return { error: dbError(error) };
  if (!count) return { error: "Only an admin can change these." };
  refreshAll();
  return { ok: true, message: `Saved.${note}` };
}

export async function addPracticeArea(_: ActionState, fd: FormData): Promise<ActionState> {
  const supabase = await createClient();
  const name = text(fd, "name");
  if (!name) return { error: "Enter a name." };
  const { error } = await supabase.from("practice_areas").insert({ name, sort: 500 });
  if (error) return { error: error.code === "23505" ? "That practice area already exists." : dbError(error) };
  refreshAll();
  return { ok: true, message: `Added ${name}.` };
}

/** Admin switch for the CV reader: while off, no CV is sent to the Claude API. */
export async function setCvReading(on: boolean) {
  const supabase = await createClient();
  const { error, count } = await supabase.from("settings").update({ ai_cv_reading: on, updated_at: new Date().toISOString() }, { count: "exact" }).eq("id", true);
  if (error) return { error: dbError(error) };
  if (!count) return { error: "Only an admin can change this." };
  refreshAll();
  return { ok: true };
}

/** Admin sets this month's AI limit in US dollars (blank: no limit). Past it, AI reading pauses until the 1st. */
export async function setAiLimit(raw: string) {
  const supabase = await createClient();
  const t = raw.replace(/[$,\s]/g, "");
  const usd = t === "" ? null : Number(t);
  if (usd !== null && (!Number.isFinite(usd) || usd < 0 || usd > 100_000)) return { error: "Enter an amount in dollars, like 5, or leave it blank for no limit." };
  const { error, count } = await supabase
    .from("settings")
    .update({ ai_monthly_limit_usd: usd === null ? null : Math.round(usd * 100) / 100, updated_at: new Date().toISOString() }, { count: "exact" })
    .eq("id", true);
  if (error) return { error: dbError(error) };
  if (!count) return { error: "Only an admin can change this." };
  refreshAll();
  return { ok: true };
}

/** Admin sets (or clears) the firm's logo: a file already uploaded to the private branding bucket. */
export async function setLogo(path: string | null) {
  if (path && !/^logo-[0-9a-f-]{36}\.(png|jpg)$/.test(path)) return { error: "That isn't a logo file." };
  const supabase = await createClient();
  const { error, count } = await supabase.from("settings").update({ logo_path: path, updated_at: new Date().toISOString() }, { count: "exact" }).eq("id", true);
  if (error) return { error: dbError(error) };
  if (!count) return { error: "Only an admin can change the logo." };
  refreshAll();
  return { ok: true };
}

/** Unlinks the signed-in person's own Google account: Google is told to cancel access, the token is cleared. */
export async function disconnectGoogle() {
  const { openToken } = await import("@/lib/google/core");
  const { forgetAccessToken, googleConfig, revokeToken } = await import("@/lib/google/server");
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const uid = claims?.claims?.sub;
  if (!uid) return { error: "You're signed out." };
  const { data: row } = await supabase.from("google_connections").select("refresh_token_enc").eq("member_id", uid).maybeSingle();
  const key = googleConfig()?.tokenKey;
  const token = row?.refresh_token_enc && key ? openToken(row.refresh_token_enc, key) : null;
  if (token) await revokeToken(token);
  const { error } = await supabase
    .from("google_connections")
    .update({ status: "disconnected", refresh_token_enc: null, last_error: null, gmail_intake: false })
    .eq("member_id", uid);
  if (error) return { error: dbError(error) };
  forgetAccessToken(uid);
  refreshAll();
  return { ok: true };
}

/** Whether Covaro puts the signed-in person's calls, interviews, follow-ups and joinings on their Google Calendar. */
export async function setCalendarSync(on: boolean) {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  const uid = claims?.claims?.sub;
  if (!uid) return { error: "You're signed out." };
  const { error } = await supabase.from("google_connections").update({ calendar_sync: on }).eq("member_id", uid);
  if (error) return { error: dbError(error) };
  refreshAll();
  return { ok: true };
}

async function myId() {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  return { supabase, uid: (claims?.claims?.sub as string | undefined) ?? null };
}

/** The signed-in person's own Gmail labels, read live from Gmail (nothing is kept). */
export async function loadGmailLabels(): Promise<{ labels?: { id: string; name: string }[]; error?: string }> {
  const { supabase, uid } = await myId();
  if (!uid) return { error: "You're signed out." };
  const { myGmailLabels } = await import("@/lib/google/gmail-intake");
  return myGmailLabels(supabase, uid);
}

/**
 * CVs from a Gmail label, for the signed-in person's own mailbox only: on with a label (mail from a few
 * days before now on is brought in), or off. Switching to another label starts that label afresh.
 */
export async function setGmailIntake(on: boolean, labelId?: string) {
  const { supabase, uid } = await myId();
  if (!uid) return { error: "You're signed out." };
  if (!on) {
    const { error } = await supabase.from("google_connections").update({ gmail_intake: false }).eq("member_id", uid);
    if (error) return { error: dbError(error) };
    refreshAll();
    return { ok: true };
  }
  const { myGmailLabels } = await import("@/lib/google/gmail-intake");
  const mine = await myGmailLabels(supabase, uid);
  if (mine.error) return { error: mine.error };
  const label = mine.labels?.find((l) => l.id === labelId);
  if (!label) return { error: "Pick one of your Gmail labels." };
  const { data: row } = await supabase.from("google_connections").select("gmail_intake, gmail_label_id, gmail_since").eq("member_id", uid).maybeSingle();
  const same = row?.gmail_label_id === label.id && row?.gmail_since;
  const { error } = await supabase
    .from("google_connections")
    .update({
      gmail_intake: true,
      gmail_label_id: label.id,
      gmail_label_name: label.name,
      gmail_since: same ? row!.gmail_since : new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
    })
    .eq("member_id", uid);
  if (error) return { error: dbError(error) };
  if (!same) await supabase.from("gmail_intake_state").update({ checked_at: null, seen_ids: [], last_error: null }).eq("member_id", uid);
  refreshAll();
  return { ok: true };
}

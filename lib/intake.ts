// Intake: what the list and the check-and-add page both work out about a CV or profile that came in.
// The rules themselves stay in Postgres (lookup, mandates_that_fit); this only calls them.
import type { createClient } from "@/lib/supabase/server";
import type { CvExtract } from "@/lib/cv-extract";

type Db = Awaited<ReturnType<typeof createClient>>;

export type Match = { id: string; full_name: string; current_firm: string | null; pqe_today: number | null; on: string[] };

/** A match on phone, email or LinkedIn is the same person; a similar name only might be. */
export const isStrong = (m: Match) => m.on.some((w) => w !== "similar name");

/** Conflict check: everyone this might already be. Same phone, email or LinkedIn, or a similar name. */
export async function findMatches(supabase: Db, x: Partial<CvExtract>, linkedinUrl?: string | null): Promise<Match[]> {
  const on = new Map<string, Set<string>>();
  const add = (id: string | null | undefined, why: string) => {
    if (!id) return;
    if (!on.has(id)) on.set(id, new Set());
    on.get(id)!.add(why);
  };
  const phones = x.phones?.length ? ((await supabase.rpc("normalize_phones", { raw: x.phones.join(", ") })).data ?? []) : [];
  const slug = (linkedinUrl ?? x.linkedin_url)?.match(/linkedin\.com\/in\/([^/?#\s]+)/i)?.[1]?.toLowerCase();
  const [byPhone, byEmail, byLinkedin, byName] = await Promise.all([
    phones.length ? supabase.from("candidate_phones").select("candidate_id").in("phone", phones) : null,
    x.emails?.length ? supabase.from("candidate_emails").select("candidate_id").in("email", x.emails) : null,
    slug ? supabase.from("candidates").select("id").eq("linkedin_slug", slug) : null,
    x.full_name ? supabase.rpc("lookup", { q: x.full_name, p_limit: 4 }) : null,
  ]);
  byPhone?.data?.forEach((r) => add(r.candidate_id, "same phone"));
  byEmail?.data?.forEach((r) => add(r.candidate_id, "same email"));
  byLinkedin?.data?.forEach((r) => add(r.id, "same LinkedIn"));
  byName?.data?.filter((r) => r.matched_on === "name").forEach((r) => add(r.candidate_id, "similar name"));
  if (!on.size) return [];
  const { data } = await supabase.from("v_candidates").select("id, full_name, current_firm, pqe_today").in("id", [...on.keys()]);
  return (data ?? [])
    .map((c) => ({ id: c.id!, full_name: c.full_name ?? "", current_firm: c.current_firm, pqe_today: c.pqe_today, on: [...on.get(c.id!)!] }))
    .sort((a, b) => Number(isStrong(b)) - Number(isStrong(a)));
}

export type Fit = {
  mandate_id: string;
  title: string;
  client: string;
  city: string | null;
  pqe_min: number | null;
  pqe_max: number | null;
  score: number;
  reasons: string[];
};

/**
 * Recall, turned around: the open mandates this person fits, from what was read (nobody is saved yet).
 * The database's own re-engagement rules. Nothing to go on, or a database without them yet: nothing.
 */
export async function openRolesThatFit(supabase: Db, x: Partial<CvExtract>, limit = 6, candidateId?: string | null): Promise<Fit[]> {
  if (!x.practice_areas?.length) return [];
  const firm = x.current_firm ? (await supabase.rpc("resolve_firm", { p_name: x.current_firm, p_create: false })).data : null;
  const { data, error } = await supabase.rpc("mandates_that_fit", {
    p_practice_areas: x.practice_areas,
    p_practice_start: x.qualified_on ? `${x.qualified_on}-01` : null,
    p_city: x.current_city ?? null,
    p_current_firm_id: firm ?? null,
    p_candidate: candidateId ?? null,
    p_limit: limit,
  });
  return error ? [] : (data ?? []);
}

/**
 * How strong a fit is, from the database's score: the firm they asked for counts 5, practice 2,
 * PQE 2, city 1. Asked for the firm, or practice + PQE + city, is strong; practice + PQE is good.
 */
export function fitLevel(score: number): "Strong" | "Good" | "Stretch" {
  return score >= 5 ? "Strong" : score >= 4 ? "Good" : "Stretch";
}

/** Where it came in from, in words: "CV · PDF", "LinkedIn · paste". */
export function fromLabel(source: string | null | undefined, fileName: string | null | undefined): string {
  if (source === "linkedin_pdf") return "LinkedIn · PDF";
  if (source === "linkedin_paste") return "LinkedIn · paste";
  if (source === "email") return "Email";
  return /\.docx?$/i.test(fileName ?? "") ? "CV · Word" : "CV · PDF";
}

/**
 * The details the AI filled in, and the ones it couldn't but matter, for the check-and-add form.
 * Field names are the form's own.
 */
export function aiMarks(x: Partial<CvExtract> | null, linkedinFromProfile: boolean) {
  if (!x) return { drafted: [] as string[], checks: {} as Record<string, string> };
  const drafted: string[] = [];
  const has = (v: unknown) => (Array.isArray(v) ? v.length > 0 : v != null && v !== "");
  if (has(x.full_name)) drafted.push("full_name");
  if (has(x.linkedin_url) && !linkedinFromProfile) drafted.push("linkedin_url");
  if (has(x.current_firm)) drafted.push("current_firm");
  if (has(x.designation)) drafted.push("designation");
  if (has(x.qualified_on)) drafted.push("pqe");
  if (has(x.graduation_year)) drafted.push("graduation_year");
  if (has(x.current_city)) drafted.push("current_city");
  if (has(x.phones)) drafted.push("phones");
  if (has(x.emails)) drafted.push("emails");
  if (has(x.practice_areas)) drafted.push("practice_areas");
  if (has(x.highlights)) drafted.push("highlights");
  drafted.push("notes");
  const checks: Record<string, string> = {};
  if (!has(x.qualified_on)) checks.pqe = "Couldn't tell when they qualified. Ask on the call.";
  if (!has(x.current_firm)) checks.current_firm = "No current firm found.";
  if (!has(x.phones)) checks.phones = "No phone number found.";
  if (!has(x.practice_areas)) checks.practice_areas = "Couldn't tell the practice. Pick it below.";
  return { drafted, checks };
}

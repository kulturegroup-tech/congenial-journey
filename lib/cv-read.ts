import "server-only";

import type { createClient } from "@/lib/supabase/server";
import { cvReaderKeySet, readCv, CV_MODEL, type InboxSource } from "@/lib/ai/cv-reader";
import { aiLimitProblem, recordAiCall } from "@/lib/ai/usage";
import { getPracticeAreas } from "@/lib/data/options";
import { formatDate } from "@/lib/format";
import { profileUrl } from "@/lib/linkedin";
import type { Json } from "@/lib/database.types";

// Reads one Intake item with the AI and stores what it found: for the read route (people dropping CVs
// in) and for CVs arriving from Gmail. One reader per item at a time, even with two tabs open.

type Db = Awaited<ReturnType<typeof createClient>>;

const STUCK_MS = 3 * 60 * 1000;

export type ReadOutcome = { ok: true; name: string | null } | { ok: false; error: string; status: number };

export async function readInboxRow(supabase: Db, id: string): Promise<ReadOutcome> {
  const [{ data: settings }, { data: row }] = await Promise.all([
    supabase.from("settings").select("ai_cv_reading").eq("id", true).maybeSingle(),
    supabase.from("cv_inbox").select("id, file_path, file_name, mime_type, status, updated_at, source, profile_url, pasted_text").eq("id", id).maybeSingle(),
  ]);
  const no = (error: string, status: number): ReadOutcome => ({ ok: false, error, status });
  if (!row) return no("That CV isn't in Intake.", 404);
  if (!settings?.ai_cv_reading) return no("Reading CVs with AI is switched off. An admin can turn it on in Settings.", 409);
  if (!cvReaderKeySet()) return no("CV reading isn't set up on the server yet.", 503);
  if (row.status === "saved" || row.status === "discarded") return no("This CV has already been dealt with.", 409);
  if (row.status === "reading" && Date.now() - new Date(row.updated_at).getTime() < STUCK_MS) return no("Already reading this one.", 409);
  const limit = await aiLimitProblem(supabase);
  if (limit) return no(limit, 429);

  // Claim it: only one reader at a time.
  const { data: claimed } = await supabase.from("cv_inbox").update({ status: "reading", error: null }).eq("id", id).eq("updated_at", row.updated_at).select("id");
  if (!claimed?.length) return no("Already reading this one.", 409);

  const fail = async (error: string, status = 422): Promise<ReadOutcome> => {
    await supabase.from("cv_inbox").update({ status: "failed", error }).eq("id", id);
    return no(error, status);
  };

  // A pasted profile is in its row (cleared after 7 days); everything else is a file in storage.
  const source = (row.source ?? "upload") as InboxSource;
  let bytes: ArrayBuffer;
  if (source === "linkedin_paste") {
    if (!row.pasted_text) return fail("What was pasted has been cleared (pastes are kept 7 days). Paste the profile again.");
    bytes = new TextEncoder().encode(row.pasted_text).buffer as ArrayBuffer;
  } else {
    const { data: blob, error: dl } = row.file_path ? await supabase.storage.from("candidate-files").download(row.file_path) : { data: null, error: true };
    if (dl || !blob) return fail("Couldn't open the file. Upload it again.");
    bytes = await blob.arrayBuffer();
  }

  const practices = (await getPracticeAreas()).map((p) => p.name);
  const result = await readCv(
    { bytes, fileName: source === "linkedin_paste" ? "pasted-profile.txt" : row.file_name, mime: source === "linkedin_paste" ? "text/plain" : row.mime_type },
    practices,
    formatDate(new Date()),
    source,
  );
  await recordAiCall(supabase, "cv_reader", result.call);
  if ("error" in result) return fail(result.error);

  // A LinkedIn profile someone dropped in with their CVs (or that was emailed in) is a profile, not a
  // CV: it is never filed or shared as one, so it's marked the way a profile brought in on purpose is.
  const spotted = result.extract.linkedin_profile === true && (source === "upload" || source === "email");
  const profile = spotted ? (row.profile_url ?? profileUrl(result.extract.linkedin_url)) : null;
  const extracted = { ...result.extract, linkedin_url: row.profile_url ?? result.extract.linkedin_url, model: CV_MODEL, read_at: new Date().toISOString() };
  const { error } = await supabase
    .from("cv_inbox")
    .update({
      status: "ready",
      extracted: extracted as unknown as Json,
      error: null,
      ...(spotted ? { source: "linkedin_pdf", profile_url: profile } : {}),
    })
    .eq("id", id);
  if (error) return fail("Read the CV but couldn't save the details. Try again.", 500);
  return { ok: true, name: result.extract.full_name };
}

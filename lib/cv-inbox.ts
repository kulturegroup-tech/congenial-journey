import "server-only";

import type { createClient } from "@/lib/supabase/server";
import { dbError } from "@/lib/forms";

type Db = Awaited<ReturnType<typeof createClient>>;

/** A LinkedIn profile someone brought in (Save to PDF, or pasted): never their CV. */
export const isLinkedinSource = (source: string | null | undefined) => source === "linkedin_pdf" || source === "linkedin_paste";

/**
 * Files an inbox CV on a candidate: it becomes their next CV version and the inbox row is marked
 * saved. The file stays where it was uploaded (candidate-files/inbox/…); candidate_files keeps the path.
 * A LinkedIn profile is only marked saved: it isn't their CV, so it is never filed as one and can
 * never be picked in Share CV.
 */
export async function fileInboxCv(supabase: Db, inboxId: string, candidateId: string): Promise<string | null> {
  const { data: row } = await supabase.from("cv_inbox").select("file_path, file_name, mime_type, status, source").eq("id", inboxId).maybeSingle();
  if (!row) return "That CV isn't in the inbox any more.";
  if (row.status === "saved") return "This CV has already been saved to a candidate.";
  if (isLinkedinSource(row.source)) {
    const { error } = await supabase.from("cv_inbox").update({ status: "saved", candidate_id: candidateId }).eq("id", inboxId);
    return error ? dbError(error) : null;
  }
  if (!row.file_path) return "This CV's file is missing. Upload it again.";
  const { count } = await supabase.from("candidate_files").select("id", { count: "exact", head: true }).eq("candidate_id", candidateId);
  const { error } = await supabase
    .from("candidate_files")
    .insert({ candidate_id: candidateId, storage_path: row.file_path, file_name: row.file_name, mime_type: row.mime_type, version: (count ?? 0) + 1 });
  if (error) return dbError(error);
  const { error: e2 } = await supabase.from("cv_inbox").update({ status: "saved", candidate_id: candidateId }).eq("id", inboxId);
  return e2 ? dbError(e2) : null;
}

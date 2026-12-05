import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { cvReaderKeySet, readCv, CV_MODEL, type InboxSource } from "@/lib/ai/cv-reader";
import { getPracticeAreas } from "@/lib/data/options";
import { formatDate } from "@/lib/format";
import type { Json } from "@/lib/database.types";

// Reads one CV from the inbox with Claude and stores what it found. A route (not a Server Action)
// so the inbox can read a few CVs side by side; Server Actions from one page run one at a time.
export const maxDuration = 120;

const STUCK_MS = 3 * 60 * 1000;

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
  const id = typeof body?.id === "string" ? body.id : null;
  if (!id) return NextResponse.json({ error: "Which CV?" }, { status: 400 });

  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) return NextResponse.json({ error: "You're signed out. Sign in again." }, { status: 401 });

  const [{ data: settings }, { data: row }] = await Promise.all([
    supabase.from("settings").select("ai_cv_reading").eq("id", true).maybeSingle(),
    supabase.from("cv_inbox").select("id, file_path, file_name, mime_type, status, updated_at, source, profile_url, pasted_text").eq("id", id).maybeSingle(),
  ]);
  if (!row) return NextResponse.json({ error: "That CV isn't in the inbox." }, { status: 404 });
  if (!settings?.ai_cv_reading) return NextResponse.json({ error: "Reading CVs with AI is switched off. An admin can turn it on in Settings." }, { status: 409 });
  if (!cvReaderKeySet()) return NextResponse.json({ error: "CV reading isn't set up on the server yet." }, { status: 503 });
  if (row.status === "saved" || row.status === "discarded") return NextResponse.json({ error: "This CV has already been dealt with." }, { status: 409 });
  if (row.status === "reading" && Date.now() - new Date(row.updated_at).getTime() < STUCK_MS)
    return NextResponse.json({ error: "Already reading this one." }, { status: 409 });

  // Claim it: only one reader at a time, even with two tabs open.
  const { data: claimed } = await supabase
    .from("cv_inbox")
    .update({ status: "reading", error: null })
    .eq("id", id)
    .eq("updated_at", row.updated_at)
    .select("id");
  if (!claimed?.length) return NextResponse.json({ error: "Already reading this one." }, { status: 409 });

  const fail = async (error: string, status = 422) => {
    await supabase.from("cv_inbox").update({ status: "failed", error }).eq("id", id);
    return NextResponse.json({ error }, { status });
  };

  // A pasted profile is in its row (cleared after 7 days); everything else is a file in storage.
  const source = (row.source ?? "upload") as InboxSource;
  let bytes: ArrayBuffer;
  if (source === "linkedin_paste") {
    if (!row.pasted_text) return fail("What was pasted has been cleared (pastes are kept 7 days). Paste the profile again.");
    bytes = new TextEncoder().encode(row.pasted_text).buffer as ArrayBuffer;
  } else {
    const { data: blob, error: dl } = row.file_path ? await supabase.storage.from("candidate-files").download(row.file_path) : { data: null, error: true };
    if (dl || !blob) return fail("Couldn't open the uploaded file. Upload it again.");
    bytes = await blob.arrayBuffer();
  }

  const practices = (await getPracticeAreas()).map((p) => p.name);
  const result = await readCv(
    { bytes, fileName: source === "linkedin_paste" ? "pasted-profile.txt" : row.file_name, mime: source === "linkedin_paste" ? "text/plain" : row.mime_type },
    practices,
    formatDate(new Date()),
    source,
  );
  if ("error" in result) return fail(result.error);

  // The address the person came from beats whatever the AI found on the page.
  const extracted = { ...result.extract, linkedin_url: row.profile_url ?? result.extract.linkedin_url, model: CV_MODEL, read_at: new Date().toISOString() };
  const { error } = await supabase
    .from("cv_inbox")
    .update({ status: "ready", extracted: extracted as unknown as Json, error: null })
    .eq("id", id);
  if (error) return fail("Read the CV but couldn't save the details. Try again.", 500);
  return NextResponse.json({ ok: true, name: result.extract.full_name });
}

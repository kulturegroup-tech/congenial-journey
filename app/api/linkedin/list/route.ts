import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { cvReaderFake, cvReaderKeySet } from "@/lib/ai/cv-reader";
import { aiLimitProblem, recordAiCalls } from "@/lib/ai/usage";
import { getPracticeAreas } from "@/lib/data/options";
import { listChecker } from "@/lib/list-check";
import { readAsItComes } from "@/lib/list-read";
import { MAX_LIST_CHARS, profileUrl, type Annotated, type ListEvent, type Ref } from "@/lib/linkedin-list";

// Reads a LinkedIn list someone pasted (a post's comments, a search page) and says who in it is already
// here, while it reads: each person is sent to the page the moment the AI has written them, then what
// the conflict check says about them, then the whole list (ListEvent, one JSON object to a line).
// Nothing is stored: the person picks who to add. A route, so a long list can take a minute.
export const maxDuration = 120;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const no = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { text?: unknown; refs?: unknown; cut?: unknown; mandateId?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.slice(0, MAX_LIST_CHARS) : "";
  const mandateId = typeof body?.mandateId === "string" && UUID.test(body.mandateId) ? body.mandateId : null;
  // The tags the page found, checked again here: a clean profile address each, or dropped.
  const refs: Ref[] = (Array.isArray(body?.refs) ? body.refs : [])
    .slice(0, 2000)
    .map((r): Ref | null => {
      const x = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
      const url = profileUrl(typeof x.url === "string" ? x.url : null);
      const ref = typeof x.ref === "string" && /^P\d{1,5}$/.test(x.ref) ? x.ref : null;
      if (!url || !ref || !text.includes(`[${ref}]`)) return null;
      return { ref, url, slug: url.split("/in/")[1], label: typeof x.label === "string" ? x.label.slice(0, 120) : null };
    })
    .filter((r): r is Ref => !!r);
  if (text.trim().length < 20) return no("There's nothing to read in what was pasted.", 400);

  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) return no("You're signed out. Sign in again.", 401);

  const a: Annotated = { text, refs, cut: body?.cut === true };
  const [{ data: settings }, { data: mandate }, practices] = await Promise.all([
    supabase.from("settings").select("ai_cv_reading").eq("id", true).maybeSingle(),
    mandateId ? supabase.from("mandates").select("id, client_id").eq("id", mandateId).maybeSingle() : Promise.resolve({ data: null }),
    getPracticeAreas(),
  ]);
  if (mandateId && !mandate) return no("That mandate is no longer here. Reload the page.", 404);
  const aiOn = !!settings?.ai_cv_reading && cvReaderKeySet() && !cvReaderFake();
  const limit = aiOn ? await aiLimitProblem(supabase) : null;

  // The page went away or pressed Stop: Claude is stopped too, and what it had written is still counted.
  const gone = new AbortController();
  request.signal.addEventListener("abort", () => gone.abort());
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: ListEvent) => {
        if (gone.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        } catch {
          gone.abort();
        }
      };
      try {
        await readAsItComes(a, {
          ai: aiOn && !limit,
          whyNot: limit ?? "Read from the links only (AI reading is off): names and headlines, no comments.",
          practices: practices.map((p) => p.name),
          signal: gone.signal,
          checker: listChecker(supabase, mandate ? { id: mandate.id, clientId: mandate.client_id } : null),
          record: (calls) => recordAiCalls(supabase, "linkedin_list", calls),
          send,
        });
      } catch {
        console.error("Reading a LinkedIn list stopped");
        send({ t: "error", error: "Something went wrong while reading the list. Paste it again." });
      }
      try {
        controller.close();
      } catch {
        // Already closed by the page.
      }
    },
    cancel() {
      gone.abort();
    },
  });
  // no-transform and x-accel-buffering: nothing between here and the page may hold lines back to
  // compress or batch them, or people would land in clumps.
  return new Response(stream, {
    headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
  });
}

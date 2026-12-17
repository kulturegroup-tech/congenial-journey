import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { cvReaderFake, cvReaderKeySet } from "@/lib/ai/cv-reader";
import { readList } from "@/lib/ai/list-reader";
import { aiLimitProblem, recordAiCall } from "@/lib/ai/usage";
import { listFromLinks, MAX_LIST_CHARS, MAX_LIST_PEOPLE, profileUrl, type Annotated, type ListEntry, type ListKind, type ListPerson, type ListReply, type Ref } from "@/lib/linkedin-list";

// Reads a LinkedIn list someone pasted (a post's comments, a search page) and says who in it is already
// here. Nothing is stored: the text arrives, the people are read out (with the AI when the firm has
// switched it on, else from the links alone) and checked against the database, and the answer goes
// back to the page, where the person picks who to add. A route, so a long list can take a minute.
export const maxDuration = 120;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest): Promise<NextResponse<ListReply>> {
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
  if (text.trim().length < 20) return NextResponse.json({ error: "There's nothing to read in what was pasted." }, { status: 400 });

  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) return NextResponse.json({ error: "You're signed out. Sign in again." }, { status: 401 });

  const a: Annotated = { text, refs, cut: body?.cut === true };
  const { data: settings } = await supabase.from("settings").select("ai_cv_reading").eq("id", true).maybeSingle();
  const aiOn = !!settings?.ai_cv_reading && cvReaderKeySet() && !cvReaderFake();
  const limit = aiOn ? await aiLimitProblem(supabase) : null;

  let people: ListPerson[];
  let kind: ListKind = "other";
  let how: "ai" | "links" = "links";
  const notes: string[] = [];
  if (aiOn && !limit) {
    const r = await readList(a);
    for (const c of r.calls) await recordAiCall(supabase, "linkedin_list", c);
    people = r.people;
    kind = r.kind;
    how = r.partsByLinks === 0 ? "ai" : "links";
    if (r.partsByLinks) notes.push(`${r.error ?? "The AI couldn't read all of it."} Part of the list was read from its links only: names, no headlines.`);
  } else {
    people = listFromLinks(a);
    kind = /\b(comment|commented|replied)\b|\b\d+[hdw]\b/i.test(text) ? "post_comments" : "other";
    if (limit) notes.push(limit);
    else if (!aiOn) notes.push("Read from the links only (AI reading is off): names and headlines, no comments.");
  }
  if (a.cut) notes.push("The paste was very long, so only its first part was read. Paste the rest separately.");
  people = people.slice(0, MAX_LIST_PEOPLE);

  if (!people.length)
    return NextResponse.json(
      {
        error: refs.length
          ? "Couldn't find anyone in what was pasted. Copy the comments (or the results) themselves, not the whole page, and paste again."
          : "No LinkedIn profile links came with what was pasted. Copy straight from the LinkedIn website in Chrome or Edge (the links come along), then paste here.",
      },
      { status: 422 },
    );

  // Conflict check for the whole list at once, in the database (people_already_here).
  const { data: rows, error } = await supabase.rpc("people_already_here", {
    p_people: people.map((p) => ({ name: p.name, slug: p.slug, firm: p.firm, emails: p.emails, phones: p.phones })),
    p_mandate: mandateId ?? undefined,
  });
  if (error) return NextResponse.json({ error: "Read the list, but couldn't check it against your candidates. Try again." }, { status: 500 });
  const byIdx = new Map<number, typeof rows>();
  for (const r of rows ?? []) byIdx.set(r.idx, [...(byIdx.get(r.idx) ?? []), r]);
  const entries: ListEntry[] = people.map((p, i) => {
    const mine = byIdx.get(i) ?? [];
    return {
      ...p,
      at_client: mine.some((r) => r.works_at_client),
      matches: mine
        .filter((r) => r.candidate_id)
        .map((r) => ({
          candidate_id: r.candidate_id!,
          full_name: r.full_name ?? "",
          current_firm: r.current_firm,
          pqe_today: r.pqe_today,
          owner_id: r.owner_id,
          last_called_at: r.last_called_at,
          has_linkedin: !!r.has_linkedin,
          matched_on: r.matched_on ?? "name",
          on_mandate: !!r.on_mandate,
          blocked: !!r.blocked,
          deletion_requested: !!r.deletion_requested,
        })),
    };
  });
  return NextResponse.json({ people: entries, kind, how, note: notes.join(" ") || null });
}

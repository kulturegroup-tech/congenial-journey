import "server-only";

import type { createClient } from "@/lib/supabase/server";
import { openRolesThatFit } from "@/lib/intake";
import { sureMatch, type ListEntry, type ListFit, type ListMatch, type ListPerson } from "@/lib/linkedin-list";

// What the database says about people read from a LinkedIn list: who is already here, whether the
// client would refuse them, and which open mandates they fit. The rules are Postgres's
// (people_already_here, check_duplicate, mandates_that_fit); this asks for a few people at a time, as
// they're read, and again for the whole list at the end.

type Db = Awaited<ReturnType<typeof createClient>>;
export type Checked = Pick<ListEntry, "matches" | "at_client">;

/** Months back from today, as "2023-07": what a stated PQE means as a practice start. */
function startFor(pqe: number | null): string | null {
  if (pqe === null) return null;
  const d = new Date(Date.now() + 5.5 * 3600_000); // India's date
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - Math.round(pqe * 12));
  return d.toISOString().slice(0, 7);
}

export function listChecker(supabase: Db, mandate: { id: string; clientId: string } | null) {
  const why = new Map<string, Promise<string | null>>();
  const fits = new Map<string, Promise<ListFit[]>>();

  /** The reason behind a "blocked", in check_duplicate's words; asked once per candidate. */
  const whyBlocked = (candidate: string) => {
    if (!mandate) return Promise.resolve(null);
    if (!why.has(candidate))
      why.set(
        candidate,
        Promise.resolve(supabase.rpc("check_duplicate", { p_candidate: candidate, p_client: mandate.clientId })).then(
          ({ data }) => data?.find((d) => d.blocking)?.detail ?? null,
          () => null,
        ),
      );
    return why.get(candidate)!;
  };

  /** Who is already here, for each person in order; null when the database couldn't be asked. */
  async function check(people: ListPerson[]): Promise<Checked[] | null> {
    const { data: rows, error } = await supabase.rpc("people_already_here", {
      p_people: people.map((p) => ({ name: p.name, slug: p.slug, firm: p.firm, emails: p.emails, phones: p.phones })),
      p_mandate: mandate?.id,
    });
    if (error) return null;
    const out: Checked[] = people.map(() => ({ matches: [], at_client: false }));
    await Promise.all(
      (rows ?? []).map(async (r) => {
        const mine = out[r.idx];
        if (!mine) return;
        if (r.works_at_client) mine.at_client = true;
        if (!r.candidate_id) return;
        const m: ListMatch = {
          candidate_id: r.candidate_id,
          full_name: r.full_name ?? "",
          current_firm: r.current_firm,
          pqe_today: r.pqe_today,
          owner_id: r.owner_id,
          last_called_at: r.last_called_at,
          has_linkedin: !!r.has_linkedin,
          matched_on: r.matched_on ?? "name",
          on_mandate: !!r.on_mandate,
          blocked: !!r.blocked,
          blocked_why: null,
          deletion_requested: !!r.deletion_requested,
        };
        mine.matches.push(m);
        if (m.blocked) m.blocked_why = await whyBlocked(m.candidate_id);
      }),
    );
    return out;
  }

  /** The open mandates someone fits, from the practice their headline or comment names. None named: none. */
  function fit(p: ListPerson, matches: ListMatch[]): Promise<ListFit[]> {
    if (!p.practice_areas.length) return Promise.resolve([]);
    const known = sureMatch({ matches });
    if (known?.deletion_requested) return Promise.resolve([]);
    const key = JSON.stringify([p.practice_areas, p.pqe_years, p.city, p.firm, known?.candidate_id ?? null]);
    if (!fits.has(key))
      fits.set(
        key,
        openRolesThatFit(supabase, { practice_areas: p.practice_areas, qualified_on: startFor(p.pqe_years), current_city: p.city, current_firm: p.firm }, 20, known?.candidate_id).then(
          (rows) => rows.map((r) => ({ mandate_id: r.mandate_id, label: `${r.client}, ${r.title}`, sure: r.score >= 4 })),
          () => [],
        ),
      );
    return fits.get(key)!;
  }

  return { check, fit };
}

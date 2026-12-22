import "server-only";

import type { AiCall } from "@/lib/ai/claude";
import { readList } from "@/lib/ai/list-reader";
import type { listChecker } from "@/lib/list-check";
import { guessKind, listFromLinks, MAX_LIST_PEOPLE, personKey, type Annotated, type ListEntry, type ListEvent, type ListKind, type ListPerson } from "@/lib/linkedin-list";

// A LinkedIn list, read and checked as it comes. People are sent on the moment they're written;
// whoever has landed since the last check goes to the database together, one question at a time, so a
// quick list doesn't turn into a hundred queries. The finished list is checked once more as a whole:
// that answer is the one people are added from.

const FITS_AT_ONCE = 5;

export async function readAsItComes(
  a: Annotated,
  o: {
    ai: boolean;
    /** Said when the AI isn't used: it's off, or this month's limit is reached. */
    whyNot: string;
    practices: string[];
    signal: AbortSignal;
    checker: ReturnType<typeof listChecker>;
    record: (calls: AiCall[]) => Promise<void>;
    send: (e: ListEvent) => void;
  },
): Promise<void> {
  const notes: string[] = [];
  let people: ListPerson[];
  let kind: ListKind;
  let how: "ai" | "links" = "links";
  const landed = new Map<string, number>();

  if (o.ai) {
    o.send({ t: "start", how: "ai" });
    const waiting: { n: number; person: ListPerson }[] = [];
    let checking: Promise<void> | null = null;
    const fitting = new Set<Promise<void>>();
    const drain = async () => {
      while (waiting.length && !o.signal.aborted) {
        const batch = waiting.splice(0);
        const rows = await o.checker.check(batch.map((b) => b.person));
        if (!rows) continue; // the check of the whole list at the end says so if the database is down
        o.send({ t: "checked", rows: batch.map((b, i) => ({ n: b.n, ...rows[i] })) });
        for (const [i, b] of batch.entries()) {
          if (!b.person.practice_areas.length) continue;
          if (fitting.size >= FITS_AT_ONCE) await Promise.race(fitting);
          const job: Promise<void> = o.checker.fit(b.person, rows[i].matches).then((fits) => {
            if (fits.length) o.send({ t: "fits", n: b.n, fits });
            fitting.delete(job);
          });
          fitting.add(job);
        }
      }
      checking = null;
    };
    const r = await readList(a, {
      practices: o.practices,
      signal: o.signal,
      onKind: (k) => o.send({ t: "kind", kind: k }),
      onPerson: (part, person) => {
        const key = personKey(person);
        // Someone in two parts of a long thread is one person on screen, as in the finished list.
        if (landed.has(key) || landed.size >= MAX_LIST_PEOPLE) return;
        const n = landed.size;
        landed.set(key, n);
        o.send({ t: "person", n, part, person });
        waiting.push({ n, person });
        checking ??= drain();
      },
      onPart: (part) => o.send({ t: "part", part }),
    });
    await o.record(r.calls);
    if (o.signal.aborted) return;
    await checking;
    people = r.people;
    kind = r.kind;
    how = r.partsByLinks === 0 ? "ai" : "links";
    if (r.partsByLinks) notes.push(`${r.error ?? "The AI couldn't read all of it."} Part of the list was read from its links only: names, no headlines.`);
  } else {
    o.send({ t: "start", how: "links" });
    people = listFromLinks(a);
    kind = guessKind(a.text);
    notes.push(o.whyNot);
  }
  if (a.cut) notes.push("The paste was very long, so only its first part was read. Paste the rest separately.");
  people = people.slice(0, MAX_LIST_PEOPLE);
  if (kind === "search_results") people = people.map((p) => ({ ...p, comment: null }));
  if (!people.length)
    return o.send({
      t: "error",
      error: a.refs.length
        ? "Couldn't find anyone in what was pasted. Copy the comments (or the results) themselves, not the whole page, and paste again."
        : "No LinkedIn profile links came with what was pasted. Copy straight from the LinkedIn website in Chrome or Edge (the links come along), then paste here.",
    });

  const checked = await o.checker.check(people);
  if (!checked) return o.send({ t: "error", error: "Read the list, but couldn't check it against your candidates. Try again." });
  const entries: ListEntry[] = await Promise.all(people.map(async (p, i) => ({ ...p, ...checked[i], fits: await o.checker.fit(p, checked[i].matches) })));
  o.send({
    t: "done",
    result: { people: entries, kind, how, note: notes.join(" ") || null },
    ns: people.map((p, i) => landed.get(personKey(p)) ?? i),
  });
}

// A LinkedIn list while it's being read: the page's own picture of it, built from the events
// /api/linkedin/list sends (ListEvent). Every count and tag on screen comes from here, so what the
// person watches is what has really been read and checked, nothing ahead of it.
// Only types are imported, so tests/linkedin-list.test.mjs loads it straight from Node.
import type { ListEntry, ListEvent, ListFit, ListKind, ListMatch, ListPerson, ListResult, PastedEntry } from "./linkedin-list";

export type LivePerson = {
  /** The order they landed in. */
  n: number;
  part: number;
  person: ListPerson;
  /** The database has answered for them. */
  checked: boolean;
  matches: ListMatch[];
  at_client: boolean;
  fits: ListFit[];
};

export type Live = {
  phase: "reading" | "done" | "failed";
  /** Stopped before the end: some of the paste was never read. */
  early: boolean;
  /** Whether the AI is reading it. (A part it couldn't read makes result.how "links"; this stays.) */
  how: "ai" | "links" | null;
  kind: ListKind;
  people: LivePerson[];
  partsDone: number[];
  /** The whole list, once it's read: who can be ticked and added. */
  result: ListResult | null;
  error: string | null;
};

export const begin = (kind: ListKind): Live => ({ phase: "reading", early: false, how: null, kind, people: [], partsDone: [], result: null, error: null });

const fromEntry = (e: ListEntry, n: number, part: number): LivePerson => ({ n, part, person: e, checked: true, matches: e.matches, at_client: e.at_client, fits: e.fits });

export function onEvent(s: Live, e: ListEvent): Live {
  if (s.phase !== "reading") return s;
  switch (e.t) {
    case "start":
      return { ...s, how: e.how };
    case "kind":
      return { ...s, kind: e.kind };
    case "person":
      return { ...s, people: [...s.people, { n: e.n, part: e.part, person: e.person, checked: false, matches: [], at_client: false, fits: [] }] };
    case "checked": {
      const by = new Map(e.rows.map((r) => [r.n, r]));
      return { ...s, people: s.people.map((p) => (by.has(p.n) ? { ...p, checked: true, matches: by.get(p.n)!.matches, at_client: by.get(p.n)!.at_client } : p)) };
    }
    case "fits":
      return { ...s, people: s.people.map((p) => (p.n === e.n ? { ...p, fits: e.fits } : p)) };
    case "part":
      return { ...s, partsDone: [...s.partsDone, e.part] };
    case "done": {
      // The final list replaces what was shown, person by person, in the order they landed.
      const parts = new Map(s.people.map((p) => [p.n, p.part]));
      const people = e.result.people.map((x, i) => fromEntry(x, e.ns[i] ?? i, parts.get(e.ns[i]) ?? 0)).sort((a, b) => a.n - b.n);
      return { ...s, phase: "done", kind: e.result.kind, people, result: e.result };
    }
    case "error":
      return { ...s, phase: "failed", error: e.error };
  }
}

/**
 * The reading stopped before the end (the connection dropped, or someone pressed Stop): whoever had
 * landed and been checked can still be added. People not checked yet are left out, never guessed at.
 */
export function endEarly(s: Live, why: string): Live {
  if (s.phase !== "reading") return s;
  const people = s.people.filter((p) => p.checked);
  if (!people.length) return { ...s, phase: "failed", error: why };
  const entries: ListEntry[] = people.map((p) => ({ ...p.person, matches: p.matches, at_client: p.at_client, fits: p.fits }));
  return { ...s, phase: "done", early: true, people, result: { people: entries, kind: s.kind, how: s.how ?? "ai", note: why } };
}

/** The result's index for each person on screen, for the ticks. */
export function resultIndex(s: Live): Map<number, number> {
  const out = new Map<number, number>();
  if (!s.result) return out;
  const at = new Map(s.result.people.map((p, i) => [p as ListPerson, i]));
  s.people.forEach((p, i) => out.set(p.n, at.get(p.person) ?? i));
  return out;
}

export type EntryTag = "pulled" | "same" | "author" | "skipped" | null;

/**
 * How far the reading has got through the paste. Long lists are read in several parts at once, so
 * `current` (the entry to keep in view) follows the first part that isn't finished, while people from
 * the later parts are already marked further down.
 */
export function progress(entries: PastedEntry[], s: Live): { read: number; current: number; tags: EntryTag[] } {
  const first = new Map<string, number>();
  entries.forEach((e, i) => {
    if (e.slug && !first.has(e.slug)) first.set(e.slug, i);
  });
  const pulled = new Set<number>();
  const slugs = new Set<string>();
  const reached = new Map<number, number>();
  for (const p of s.people) {
    if (p.person.slug) slugs.add(p.person.slug);
    const i = p.person.slug && first.has(p.person.slug) ? first.get(p.person.slug)! : entries.findIndex((e) => e.name === p.person.name || (!e.slug && !!e.text?.includes(p.person.name)));
    if (i < 0) continue;
    pulled.add(i);
    const part = entries[i].part;
    reached.set(part, Math.max(reached.get(part) ?? -1, i));
  }
  const over = s.phase === "done" && !s.early;
  const finished = new Set(s.partsDone);
  let read = 0;
  const tags = entries.map((e, i): EntryTag => {
    if (!over && !finished.has(e.part) && i > (reached.get(e.part) ?? -1)) return pulled.has(i) ? "pulled" : null;
    read++;
    if (pulled.has(i)) return "pulled";
    if (e.author) return "author";
    return e.slug && slugs.has(e.slug) ? "same" : "skipped";
  });
  let current = -1;
  if (s.phase === "reading") {
    const parts = [...new Set(entries.map((e) => e.part))].sort((a, b) => a - b);
    const open = parts.find((p) => !finished.has(p));
    if (open !== undefined) current = reached.get(open) ?? -1;
  }
  return { read, current, tags };
}

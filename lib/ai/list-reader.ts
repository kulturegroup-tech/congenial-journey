import "server-only";

import { kindOf, LIST_SYSTEM, listFromLinks, listTool, mergePeople, personKey, personReader, splitList, type Annotated, type ListKind, type ListPerson } from "@/lib/linkedin-list";
import { streamWithTool, type AiCall } from "./claude";

// Reads a pasted LinkedIn list with the Claude API: in parts of about 30 people (so each prompt stays
// small, quick and in the cheap price band), a few parts at a time. Each person is handed on the moment
// Claude has written them (onPerson), already checked against the page (personReader). A part the AI
// couldn't read, or not to its end, is finished from its links, so nobody in the paste is lost.
// Nothing pasted is kept or logged.

const AT_ONCE = 5;

export type ListReading = { people: ListPerson[]; kind: ListKind; calls: AiCall[]; partsByLinks: number; error: string | null };

async function pool<T>(items: T[], n: number, fn: (item: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}

function listError(status: number | null, body: string, timedOut: boolean): string {
  if (status === null) return timedOut ? "Reading the list took too long." : "Couldn't reach the AI.";
  if (status === 200) return "The AI didn't return the list.";
  if (status === 401 || status === 403) return "AI reading isn't set up correctly on the server. Let Priyanshi know.";
  if (status === 400 && /credit|balance|billing/i.test(body)) return "AI reading is paused on the server. Let Priyanshi know.";
  if (status === 429 || status === 529 || status === 503) return "The AI is busy right now.";
  return `The AI couldn't read part of the list (error ${status}).`;
}

export async function readList(
  a: Annotated,
  on: {
    practices: string[];
    /** Stops the calls to Claude: the person left, or pressed Stop. */
    signal?: AbortSignal;
    onKind: (kind: ListKind) => void;
    onPerson: (part: number, person: ListPerson) => void;
    onPart: (part: number) => void;
  },
): Promise<ListReading> {
  const parts = splitList(a);
  const lists: ListPerson[][] = parts.map(() => []);
  const kinds: ListKind[] = [];
  const calls: AiCall[] = [];
  const tool = listTool(on.practices);
  let error: string | null = null;
  let partsByLinks = 0;

  await pool(parts, AT_ONCE, async (part, i) => {
    if (on.signal?.aborted) return;
    const read = personReader(part, on.practices);
    let kind: ListKind | null = null;
    const got = lists[i];
    const land = (p: ListPerson) => {
      got.push(p);
      on.onPerson(i, p);
    };
    const ask = () =>
      streamWithTool({
        system: LIST_SYSTEM,
        tool,
        listKey: "people",
        content: [{ type: "text", text: `${parts.length > 1 ? `Part ${i + 1} of ${parts.length} of one page. ` : ""}The copied page:\n\n${part.text}` }],
        maxTokens: 8000,
        timeoutMs: 90_000,
        signal: on.signal,
        onItem: (item, fields) => {
          if (!kind && fields.kind) {
            kind = kindOf(fields.kind);
            kinds.push(kind);
            on.onKind(kind);
          }
          const p = read(item);
          if (p) land(kind === "search_results" ? { ...p, comment: null } : p);
        },
      });
    let answer = await ask();
    // Busy or rate-limited before anyone landed: one more go after a moment.
    if (!answer.ok && !got.length && !on.signal?.aborted && (answer.status === 429 || answer.status === 529 || answer.status === 503)) {
      if (answer.call) calls.push(answer.call);
      await new Promise((r) => setTimeout(r, 4000));
      answer = await ask();
    }
    if (answer.call) calls.push(answer.call);
    if (on.signal?.aborted) return;
    if (!answer.ok) error = listError(answer.status, answer.body, answer.timedOut);
    // Not read to its end, or nobody found where the links name people: the links finish the part.
    if (!answer.ok || answer.cut || !got.length) {
      const have = new Set(got.map(personKey));
      const rest = listFromLinks(part).filter((p) => !have.has(personKey(p)));
      if (rest.length) {
        partsByLinks++;
        rest.forEach(land);
      }
    }
    on.onPart(i);
  });

  const kind: ListKind = kinds.filter((k) => k === "search_results").length > kinds.length / 2 ? "search_results" : kinds.some((k) => k === "post_comments") ? "post_comments" : "other";
  return { people: mergePeople(lists), kind, calls, partsByLinks, error };
}

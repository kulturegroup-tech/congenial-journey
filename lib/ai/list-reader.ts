import "server-only";

import { LIST_SYSTEM, listFromLinks, listTool, mergePeople, splitList, tidyPeople, type Annotated, type ListKind, type ListPerson } from "@/lib/linkedin-list";
import { askWithTool, type AiCall } from "./claude";

// Reads a pasted LinkedIn list with the Claude API: in parts of about 30 people (so each prompt stays
// small, quick and in the cheap price band), a few parts at a time. Everything the AI says is checked
// against the page (tidyPeople). A part the AI couldn't read falls back to its links, so nobody in the
// paste is lost. Nothing pasted is kept or logged.

const PER_PART = 30;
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
  if (status === 401 || status === 403) return "AI reading isn't set up correctly on the server. Let Priyanshi know.";
  if (status === 400 && /credit|balance|billing/i.test(body)) return "AI reading is paused on the server. Let Priyanshi know.";
  if (status === 429 || status === 529 || status === 503) return "The AI is busy right now.";
  return `The AI couldn't read part of the list (error ${status}).`;
}

export async function readList(a: Annotated): Promise<ListReading> {
  const parts = splitList(a, PER_PART);
  const found: ({ kind: ListKind; people: ListPerson[] } | null)[] = parts.map(() => null);
  const calls: AiCall[] = [];
  let error: string | null = null;

  await pool(parts, AT_ONCE, async (part, i) => {
    const ask = () =>
      askWithTool({
        system: LIST_SYSTEM,
        tool: listTool(),
        content: [{ type: "text", text: `${parts.length > 1 ? `Part ${i + 1} of ${parts.length} of one page. ` : ""}The copied page:\n\n${part.text}` }],
        maxTokens: 8000,
        timeoutMs: 90_000,
      });
    let answer = await ask();
    // Busy or rate-limited: one more go after a moment.
    if (!answer.ok && (answer.status === 429 || answer.status === 529 || answer.status === 503)) {
      if (answer.call) calls.push(answer.call);
      await new Promise((r) => setTimeout(r, 4000));
      answer = await ask();
    }
    if (answer.call) calls.push(answer.call);
    if (answer.ok) found[i] = tidyPeople(answer.input, part);
    else error = listError(answer.status, answer.body, answer.timedOut);
  });

  // What the AI read, and for any part it couldn't, the people its links name.
  let partsByLinks = 0;
  const lists = parts.map((part, i) => {
    if (found[i]) return found[i]!.people;
    partsByLinks++;
    return listFromLinks(part);
  });
  const kinds = found.filter((f) => f).map((f) => f!.kind);
  const kind: ListKind = kinds.filter((k) => k === "search_results").length > kinds.length / 2 ? "search_results" : kinds.some((k) => k === "post_comments") ? "post_comments" : "other";
  return { people: mergePeople(lists), kind, calls, partsByLinks, error };
}

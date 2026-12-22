// Claude's reply while it's still being written. The API sends it as server-sent events; a tool's
// input arrives as JSON in pieces cut anywhere (input_json_delta). These pick each whole item out of a
// list in that JSON the moment its closing brace arrives, so a person in a LinkedIn list can be shown
// before the rest are written.
// No imports, so tests/ai.test.mjs loads it straight from Node.

export type StreamEvent = { type: string } & Record<string, unknown>;

/** Text in pieces of any size → the whole events in it so far. A half-sent event waits for the rest. */
export function eventReader() {
  let rest = "";
  return (piece: string): StreamEvent[] => {
    rest += piece;
    const out: StreamEvent[] = [];
    for (;;) {
      const gap = /\r?\n\r?\n/.exec(rest);
      if (!gap) return out;
      const data = rest
        .slice(0, gap.index)
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      rest = rest.slice(gap.index + gap[0].length);
      if (!data) continue;
      try {
        const e = JSON.parse(data) as StreamEvent;
        if (e && typeof e.type === "string") out.push(e);
      } catch {
        // Not JSON: nothing the API sends, so nothing to read.
      }
    }
  };
}

const parse = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};

/**
 * Reads an object like {"kind": "…", "people": [{…}, {…}]} as its text arrives. push() returns the
 * items of `listKey` that are now complete; `fields` holds the object's own text values so far.
 */
export function itemReader(listKey: string) {
  let text = "";
  let at = 0;
  let inString = false;
  let escaped = false;
  let stringFrom = 0;
  let depth = 0;
  let key: string | null = null;
  let wantKey = false;
  let inList = false;
  let itemFrom = -1;
  const fields: Record<string, string> = {};
  return {
    fields,
    text: () => text,
    push(piece: string): unknown[] {
      text += piece;
      const items: unknown[] = [];
      for (; at < text.length; at++) {
        const c = text[at];
        if (inString) {
          if (escaped) escaped = false;
          else if (c === "\\") escaped = true;
          else if (c === '"') {
            inString = false;
            if (depth === 1) {
              const s = parse(text.slice(stringFrom, at + 1));
              if (typeof s === "string") {
                if (wantKey) key = s;
                else if (key) fields[key] = s;
              }
            }
          }
        } else if (c === '"') {
          inString = true;
          stringFrom = at;
        } else if (c === "{") {
          if (inList && depth === 2) itemFrom = at;
          depth++;
          if (depth === 1) wantKey = true;
        } else if (c === "[") {
          depth++;
          if (depth === 2 && key === listKey) inList = true;
        } else if (c === "}") {
          depth--;
          if (inList && depth === 2 && itemFrom >= 0) {
            const item = parse(text.slice(itemFrom, at + 1));
            if (item !== undefined) items.push(item);
            itemFrom = -1;
          }
        } else if (c === "]") {
          depth--;
          if (inList && depth === 1) inList = false;
        } else if (depth === 1 && c === ":") wantKey = false;
        else if (depth === 1 && c === ",") wantKey = true;
      }
      return items;
    },
  };
}

/** One reply from the API, read as it arrives: the items of the tool's list, and how the reply ended. */
export function replyReader(tool: string, listKey: string) {
  const events = eventReader();
  const input = itemReader(listKey);
  const state = {
    model: null as string | null,
    usage: {} as Record<string, number>,
    /** The tool call has begun. */
    started: false,
    /** The API said the reply is complete. */
    finished: false,
    stop: null as string | null,
    /** An error sent in the middle of the reply, e.g. overloaded_error. */
    error: null as string | null,
  };
  let block = -1;
  const count = (u: unknown) => {
    for (const [k, v] of Object.entries((u ?? {}) as Record<string, unknown>)) if (typeof v === "number") state.usage[k] = v;
  };
  return {
    state,
    fields: input.fields,
    text: input.text,
    push(piece: string): unknown[] {
      const found: unknown[] = [];
      for (const e of events(piece)) {
        if (e.type === "message_start") {
          const m = (e.message ?? {}) as { model?: unknown; usage?: unknown };
          if (typeof m.model === "string") state.model = m.model;
          count(m.usage);
        } else if (e.type === "content_block_start") {
          const b = (e.content_block ?? {}) as { type?: unknown; name?: unknown };
          if (b.type === "tool_use" && b.name === tool && !state.started) {
            block = e.index as number;
            state.started = true;
          }
        } else if (e.type === "content_block_delta") {
          const d = (e.delta ?? {}) as { type?: unknown; partial_json?: unknown };
          if (state.started && e.index === block && d.type === "input_json_delta" && typeof d.partial_json === "string") found.push(...input.push(d.partial_json));
        } else if (e.type === "message_delta") {
          count(e.usage); // running totals, so the last one stands
          const stop = ((e.delta ?? {}) as { stop_reason?: unknown }).stop_reason;
          if (typeof stop === "string") state.stop = stop;
        } else if (e.type === "message_stop") state.finished = true;
        else if (e.type === "error") {
          const t = ((e.error ?? {}) as { type?: unknown }).type;
          state.error = typeof t === "string" ? t : "error";
        }
      }
      return found;
    },
  };
}

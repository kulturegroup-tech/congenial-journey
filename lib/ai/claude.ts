import "server-only";

import { usageOf, type Usage } from "./pricing";
import { replyReader } from "./stream";

// One call to the Claude API (Anthropic) that must answer with a given tool, for the CV reader and the
// LinkedIn list reader. The firm's own key is ANTHROPIC_API_KEY on the server; ANTHROPIC_MODEL picks
// the model. Never any other credentials or address. Nothing sent or received is logged: errors carry
// the status code only. Every call reports the tokens it used, so the firm's AI bill can be kept.

const API = "https://api.anthropic.com/v1/messages";
export const AI_MODEL = process.env.ANTHROPIC_MODEL || "claude-haiku-5-5";

/** What one call used, for ai_usage. */
export type AiCall = { model: string; usage: Usage; ok: boolean };

export type ToolAnswer =
  | { ok: true; input: unknown; call: AiCall }
  | { ok: false; status: number | null; body: string; timedOut: boolean; call: AiCall | null };

export async function askWithTool(o: {
  system: string;
  tool: { name: string };
  content: unknown[];
  maxTokens: number;
  timeoutMs: number;
}): Promise<ToolAnswer> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { ok: false, status: null, body: "no key", timedOut: false, call: null };
  let res: Response;
  try {
    res = await fetch(API, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: AI_MODEL,
        max_tokens: o.maxTokens,
        system: o.system,
        tools: [o.tool],
        tool_choice: { type: "tool", name: o.tool.name },
        messages: [{ role: "user", content: o.content }],
      }),
      signal: AbortSignal.timeout(o.timeoutMs),
    });
  } catch (e) {
    return { ok: false, status: null, body: "", timedOut: e instanceof Error && e.name === "TimeoutError", call: null };
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    console.error(`Claude API answered ${res.status}`);
    return { ok: false, status: res.status, body, timedOut: false, call: null };
  }
  const data = (await res.json().catch(() => null)) as { model?: string; content?: { type: string; name?: string; input?: unknown }[] } | null;
  const call: AiCall = { model: typeof data?.model === "string" ? data.model : AI_MODEL, usage: usageOf(data), ok: false };
  const used = data?.content?.find((b) => b.type === "tool_use" && b.name === o.tool.name);
  if (!used) return { ok: false, status: 200, body: "no tool call", timedOut: false, call };
  return { ok: true, input: used.input, call: { ...call, ok: true } };
}

export type StreamAnswer =
  /** cut: the reply hit its length limit, so the list may be missing its end. */
  | { ok: true; cut: boolean; call: AiCall }
  | { ok: false; status: number | null; body: string; timedOut: boolean; call: AiCall | null };

const MID_REPLY: Record<string, number> = { overloaded_error: 529, rate_limit_error: 429, authentication_error: 401, permission_error: 403 };

/**
 * The same kind of call, read while Claude is still writing: onItem gets each item of the tool's
 * `listKey` list as soon as it's complete, with the text values written before it. Without
 * eager_input_streaming the API holds a whole list back until its last item is written.
 */
export async function streamWithTool(o: {
  system: string;
  tool: { name: string };
  listKey: string;
  content: unknown[];
  maxTokens: number;
  timeoutMs: number;
  signal?: AbortSignal;
  onItem: (item: unknown, fields: Record<string, string>) => void;
}): Promise<StreamAnswer> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { ok: false, status: null, body: "no key", timedOut: false, call: null };
  const timeout = AbortSignal.timeout(o.timeoutMs);
  const signal = o.signal ? AbortSignal.any([timeout, o.signal]) : timeout;
  let res: Response;
  try {
    res = await fetch(API, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: AI_MODEL,
        max_tokens: o.maxTokens,
        stream: true,
        system: o.system,
        tools: [{ ...o.tool, eager_input_streaming: true }],
        tool_choice: { type: "tool", name: o.tool.name },
        messages: [{ role: "user", content: o.content }],
      }),
      signal,
    });
  } catch {
    return { ok: false, status: null, body: "", timedOut: timeout.aborted, call: null };
  }
  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => "");
    console.error(`Claude API answered ${res.status}`);
    return { ok: false, status: res.status, body, timedOut: false, call: null };
  }
  const reply = replyReader(o.tool.name, o.listKey);
  const reader = res.body.getReader();
  const text = new TextDecoder();
  let broke = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const item of reply.push(text.decode(value, { stream: true }))) o.onItem(item, reply.fields);
    }
  } catch {
    broke = true;
  }
  const s = reply.state;
  const whole = s.finished && !s.error && !broke;
  // What a reply that stopped half-way wrote is still paid for, but only a finished one says how much:
  // about 3.5 characters of JSON to a token.
  const usage = usageOf({ usage: whole ? s.usage : { ...s.usage, output_tokens: Math.max(s.usage.output_tokens ?? 0, Math.ceil(reply.text().length / 3.5)) } });
  const call: AiCall = { model: s.model ?? AI_MODEL, usage, ok: whole && s.started };
  if (!whole) return { ok: false, status: s.error ? (MID_REPLY[s.error] ?? 500) : null, body: s.error ?? "", timedOut: timeout.aborted, call: s.model ? call : null };
  if (!s.started) return { ok: false, status: 200, body: "no tool call", timedOut: false, call };
  return { ok: true, cut: s.stop === "max_tokens", call };
}

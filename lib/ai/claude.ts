import "server-only";

import { usageOf, type Usage } from "./pricing";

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

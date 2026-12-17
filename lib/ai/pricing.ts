// What a call to the Claude API costs, in US dollars, from Anthropic's price list
// (platform.claude.com/docs/en/about-claude/pricing; checked 17 Dec 2026). Haiku 5.5 is priced by the
// length of the prompt: a request whose prompt is over 100,000 tokens pays the higher rate on all of it,
// which is why long LinkedIn lists are read in parts. A model not listed here has no known price: its
// calls are counted, their cost shows as unknown.
// No imports, so tests/ai.test.mjs loads it straight from Node.

type Rate = { input: number; output: number }; // per million tokens
const PRICES: { prefix: string; base: Rate; long?: Rate }[] = [
  { prefix: "claude-haiku-5-5", base: { input: 0.1, output: 0.5 }, long: { input: 0.5, output: 2.5 } },
  { prefix: "claude-sonnet-5-5", base: { input: 2, output: 10 } },
  { prefix: "claude-opus-5-5", base: { input: 4, output: 20 } },
  { prefix: "claude-haiku-4-5", base: { input: 1, output: 5 } },
];
const LONG_PROMPT = 100_000;

export type Usage = { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };

/** The tokens a reply says it used, or zeros when it doesn't say. */
export function usageOf(reply: unknown): Usage {
  const u = (reply && typeof reply === "object" ? (reply as { usage?: Record<string, unknown> }).usage : null) ?? {};
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
  return {
    input_tokens: n(u.input_tokens),
    output_tokens: n(u.output_tokens),
    cache_creation_input_tokens: n(u.cache_creation_input_tokens),
    cache_read_input_tokens: n(u.cache_read_input_tokens),
  };
}

/** Dollars for one call; null when the model's price isn't known. Cache writes and reads count as input. */
export function costUsd(model: string, u: Usage): number | null {
  const p = PRICES.find((x) => model === x.prefix || model.startsWith(`${x.prefix}-`));
  if (!p) return null;
  const input = u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  const rate = p.long && input > LONG_PROMPT ? p.long : p.base;
  return Math.round(((input * rate.input + u.output_tokens * rate.output) / 1_000_000) * 1e6) / 1e6;
}

/** About what a dollar is in rupees, for showing costs to the firm (mid-December 2026). Only ever "about". */
export const USD_TO_INR = 93;

/** "$0.0420 (about ₹3.91)", "$12.30 (about ₹1,144)". Small amounts keep their small digits. */
export function money(usd: number): string {
  const d = usd < 1 ? usd.toFixed(4) : usd.toFixed(2);
  const inr = usd * USD_TO_INR;
  const r = inr < 10 ? inr.toFixed(2) : Math.round(inr).toLocaleString("en-IN");
  return `$${d} (about ₹${r})`;
}

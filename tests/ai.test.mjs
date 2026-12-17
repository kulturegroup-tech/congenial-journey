// What AI calls cost (lib/ai/pricing.ts). Run: node --no-warnings tests/ai.test.mjs
import assert from "node:assert/strict";
import { costUsd, money, usageOf, USD_TO_INR } from "../lib/ai/pricing.ts";

let n = 0;
const eq = (a, b, msg) => (assert.deepEqual(a, b, msg), n++);

eq(usageOf({ usage: { input_tokens: 9000, output_tokens: 700 } }), { input_tokens: 9000, output_tokens: 700, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, "tokens read from the reply");
eq(usageOf(null).input_tokens + usageOf({ usage: { input_tokens: "x", output_tokens: -3 } }).output_tokens, 0, "a reply without usage counts nothing");
// Haiku 5.5: $0.10 in, $0.50 out per million tokens, up to a 100,000-token prompt.
eq(costUsd("claude-haiku-5-5", { input_tokens: 9000, output_tokens: 700 }), 0.00125, "a CV read: 9,000 in, 700 out = $0.00125");
eq(costUsd("claude-haiku-5-5-20261007", { input_tokens: 1_000_000, output_tokens: 0 }), 0.5, "a prompt over 100,000 tokens pays the higher rate on all of it");
eq(costUsd("claude-haiku-5-5", { input_tokens: 50_000, output_tokens: 0, cache_read_input_tokens: 60_000 }), 0.055, "cache reads count towards the prompt's length");
eq(costUsd("claude-sonnet-5-5", { input_tokens: 1_000_000, output_tokens: 1_000_000 }), 12, "Sonnet 5.5: $2 in, $10 out");
eq(costUsd("some-other-model", { input_tokens: 10, output_tokens: 10 }), null, "an unknown model's cost is unknown, not zero");
eq(money(0.00125), `$0.0013 (about ₹${(0.00125 * USD_TO_INR).toFixed(2)})`, "small amounts keep their digits");
eq(money(12.3), `$12.30 (about ₹${Math.round(12.3 * USD_TO_INR).toLocaleString("en-IN")})`, "larger ones in whole rupees");

console.log(`${n} AI cost checks passed`);

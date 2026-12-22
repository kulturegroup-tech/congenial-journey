// What AI calls cost (lib/ai/pricing.ts), and reading a reply while it's written (lib/ai/stream.ts). Run: node --no-warnings tests/ai.test.mjs
import assert from "node:assert/strict";
import { costUsd, money, usageOf, USD_TO_INR } from "../lib/ai/pricing.ts";
import { eventReader, itemReader, replyReader } from "../lib/ai/stream.ts";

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

// --- A reply read as it's written -------------------------------------------------------------------
const events = eventReader();
eq(events('event: ping\ndata: {"type": "pi'), [], "half an event waits");
eq(events('ng"}\n\nevent: message_stop\r\ndata: {"type":"message_stop"}\r\n\r\n').map((e) => e.type), ["ping", "message_stop"], "…and comes out whole once the rest arrives, with either kind of line ending");
eq(events("data: not json\n\n: a comment\n\n"), [], "anything that isn't an event is ignored");

const whole = { kind: "post_comments", people: [{ name: 'Asha "AT" Testcase', comment: "Interested } ] , { [", emails: ["a@example.com"], nested: { deep: [1, { x: 2 }] } }, { name: "Bharat \\\\ Sample" }, { name: "Chitra é 🙂" }], other: [{ name: "Not a person" }] };
const text = JSON.stringify(whole, null, 1);
for (const size of [1, 2, 7, 50, text.length]) {
  const r = itemReader("people");
  const got = [];
  for (let i = 0; i < text.length; i += size) got.push(...r.push(text.slice(i, i + size)));
  eq(got, whole.people, `every person comes out whole, whatever the pieces (${size} characters)`);
  eq(r.fields, { kind: "post_comments" }, "with the values written beside the list");
}
const early = itemReader("people");
eq(early.push('{"kind":"post_comments","people":[{"name":"Asha"},{"na').map((p) => p.name), ["Asha"], "someone is out as soon as their entry closes, while the next is still being written");
eq(early.push('me":"Bharat"}').map((p) => p.name), ["Bharat"], "…and the next as soon as theirs does");

// The API's own framing (platform.claude.com/docs/en/build-with-claude/streaming), with made-up people.
const sse = (list) => list.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const json = (index, partial_json) => ({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
const head = [
  { type: "message_start", message: { model: "claude-haiku-5-5", usage: { input_tokens: 3100, output_tokens: 2 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "ping" },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: '{"people":[{"name":"Only talking"}]}' } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", name: "record_people", input: {} } },
  json(1, ""),
  json(1, '{"kind": "search_results", "people": [{"name": "As'),
  json(1, 'ha Testcase"}, {"name": "Bha'),
];
const good = replyReader("record_people", "people");
eq(good.push(sse(head)).map((p) => p.name), ["Asha Testcase"], "people are read from the tool's input only, never from its chatter");
eq([good.fields.kind, good.state.finished], ["search_results", false], "the page's kind is known before the end");
eq(good.push(sse([json(1, 'rat"}]}'), { type: "content_block_stop", index: 1 }, { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 240 } }, { type: "message_stop" }])).map((p) => p.name), ["Bharat"], "the last one comes with the end");
eq([good.state.finished, good.state.stop, usageOf(good.state)], [true, "tool_use", { input_tokens: 3100, output_tokens: 240, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }], "and the bill: tokens in from the start, tokens out from the end");
const bad = replyReader("record_people", "people");
bad.push(sse([...head, { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }]));
eq([bad.state.error, bad.state.finished], ["overloaded_error", false], "an error in the middle of a reply is noticed");

console.log(`${n} AI checks passed`);

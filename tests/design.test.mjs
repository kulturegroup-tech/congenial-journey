// Design hygiene: the rules in CLAUDE.md ("Design system"), checked on every screen so they don't drift.
// Run: node --no-warnings tests/design.test.mjs
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Documents and outside pages keep their own type: the printed tax invoice, the sign-in screen,
// the client's page (Client Room) and the drawn illustrations.
const EXEMPT = /invoices\/\[id\]|^app\/login\/|^app\/portal\/|illustrations\.tsx$/;
const files = execSync("git ls-files 'app/**/*.tsx' 'components/*.tsx'", { encoding: "utf8" })
  .split("\n")
  .filter(Boolean)
  .filter((f) => !EXEMPT.test(f));

const SIZES = new Set([12, 13, 14, 16, 20, 28, 44]);
const RADII = new Set(["xl", "2xl", "3xl", "full"]);
// Avatars keep their own pastels (ui.tsx); everything else uses tokens from app/globals.css.
const HEX_OK = new Set(["components/ui.tsx"]);

let checks = 0;
const problems = [];
for (const f of files) {
  const src = readFileSync(f, "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""); // comments may mention anything
  for (const m of code.matchAll(/\btext-\[([0-9.]+)px\]/g)) {
    checks++;
    if (!SIZES.has(Number(m[1]))) problems.push(`${f}: text-[${m[1]}px] is off the scale (12, 13, 14, 16, 20, 28, 44)`);
  }
  for (const m of code.matchAll(/\btext-(xs|sm|base|lg|xl|[2-9]xl)\b/g)) problems.push(`${f}: text-${m[1]}: use the px scale`);
  for (const m of code.matchAll(/\brounded(?:-[trbl]{1,2})?(?:-(none|sm|md|lg|xl|2xl|3xl|full|\[[^\]]+\]))?(?=[\s"'`}])/g)) {
    checks++;
    if (!m[1] || !RADII.has(m[1])) problems.push(`${f}: ${m[0]}: corners are xl, 2xl, 3xl or full`);
  }
  if (!HEX_OK.has(f)) for (const m of code.matchAll(/#[0-9a-fA-F]{6}\b/g)) problems.push(`${f}: ${m[0]}: use a colour token`);
  // The AI mark is the nib (AiTag in components/form.tsx), never sparkles.
  if (/\bSparkles\b/.test(code)) problems.push(`${f}: Sparkles icon: the AI mark is the nib (AiTag)`);
  checks++;
}

assert.deepEqual(problems, [], `Design rules broken:\n${problems.join("\n")}`);
console.log(`design: ${checks} checks across ${files.length} screens and parts, all on the system`);

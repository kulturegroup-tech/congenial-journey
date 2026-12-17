import "server-only";

import type { createClient } from "@/lib/supabase/server";
import type { AiCall } from "./claude";
import { costUsd, money } from "./pricing";

// The firm's AI bill as it happens (migration 23): every call to the Claude API is written down with
// the tokens it used and what that cost, and a monthly limit an admin sets pauses AI reading once it's
// reached. Best effort: a database without the table yet just doesn't count.

type Db = Awaited<ReturnType<typeof createClient>>;
export type AiFeature = "cv_reader" | "linkedin_list";

export async function recordAiCall(supabase: Db, feature: AiFeature, call: AiCall | null): Promise<void> {
  if (!call) return;
  const u = call.usage;
  const input = u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  await supabase
    .from("ai_usage")
    .insert({ feature, model: call.model.slice(0, 80), input_tokens: input, output_tokens: u.output_tokens, cost_usd: costUsd(call.model, u), ok: call.ok })
    .then(
      () => undefined,
      () => undefined,
    );
}

/** Why AI reading is paused this month, or null when it isn't. */
export async function aiLimitProblem(supabase: Db): Promise<string | null> {
  const [{ data: s }, { data: spent, error }] = await Promise.all([
    supabase.from("settings").select("ai_monthly_limit_usd").eq("id", true).maybeSingle(),
    supabase.rpc("ai_cost_this_month"),
  ]);
  const limit = s?.ai_monthly_limit_usd;
  if (limit == null || error) return null;
  if (Number(spent ?? 0) < Number(limit)) return null;
  return `This month's AI limit (${money(Number(limit))}) has been reached, so AI reading is paused until the 1st. An admin can raise it in Settings.`;
}

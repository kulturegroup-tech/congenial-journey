import type { Metadata } from "next";
import { Suspense } from "react";
import { History } from "lucide-react";
import Link from "@/components/fast-link";
import { Empty, Page, PageHeader, TableSkeleton } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { getSession, getTeamNames } from "@/lib/auth/member";
import { BRAND_NAME } from "@/lib/brand";
import { ago, daysSince, formatPqe } from "@/lib/format";
import { RecallPerson, type RecallPersonData } from "./parts";

export const metadata: Metadata = { title: "Recall" };

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

export default function RecallPage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHeader
        title="Recall"
        description="People your team has spoken to before who fit a mandate that's open right now: matched on the firms they asked for, practice, PQE today and city. Anyone the client would refuse as a duplicate is left out."
      />
      <Page>
        <Suspense fallback={<TableSkeleton />}>
          <RecallBody searchParams={searchParams} />
        </Suspense>
      </Page>
    </>
  );
}

/** Reads candidates in batches, so a long list of ids never makes an address too long. */
async function inBatches<T>(ids: string[], read: (batch: string[]) => PromiseLike<{ data: T[] | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...((await read(ids.slice(i, i + 100))).data ?? []));
  return out;
}

async function RecallBody({ searchParams }: { searchParams: SP }) {
  const everyone = one((await searchParams).who) === "all";
  const supabase = await createClient();
  const [session, team, board, total, withPractice] = await Promise.all([
    getSession(),
    getTeamNames(),
    supabase.rpc("recall_board", { p_per_mandate: 30 }),
    supabase.from("candidates").select("id", { count: "exact", head: true }).is("deletion_requested_at", null),
    supabase.from("candidates").select("id", { count: "exact", head: true }).is("deletion_requested_at", null).filter("practice_areas", "neq", "{}"),
  ]);
  if (session.state !== "member") return null;
  if (board.error) return <Empty title="Couldn't load Recall">{board.error.message}</Empty>;
  const me = session.member.id;
  const rows = board.data ?? [];
  // For me: my mandates, and people I was the last to speak to.
  const isMine = (r: (typeof rows)[number]) => r.mandate_owner === me || r.last_recruiter_id === me;
  const shown = everyone ? rows : rows.filter(isMine);

  const ids = [...new Set(shown.map((r) => r.candidate_id))];
  const details = new Map(
    (
      await inBatches(ids, (batch) =>
        supabase.from("v_candidates").select("id, designation, current_firm, current_city, pqe_today, phones").in("id", batch),
      )
    ).map((c) => [c.id, c]),
  );

  const people = new Map<string, RecallPersonData & { best: number; quietDays: number }>();
  for (const r of shown) {
    const c = details.get(r.candidate_id);
    let p = people.get(r.candidate_id);
    if (!p) {
      const by = r.last_called_at && r.last_recruiter_id ? (team[r.last_recruiter_id] ?? "Someone").split(" ")[0] : null;
      p = {
        id: r.candidate_id,
        name: r.full_name,
        line: [c?.designation, c?.current_firm, r.pqe_today != null ? formatPqe(r.pqe_today) : null, c?.current_city].filter(Boolean).join(" · ") || "Details not filled in yet",
        phone: c?.phones?.[0] ?? null,
        last: r.last_called_at ? `${by ?? "Someone"} spoke to them ${ago(r.last_called_at)}` : "Nobody has called them yet",
        fits: [],
        best: 0,
        quietDays: r.last_called_at ? daysSince(r.last_called_at) : 100_000,
      };
      people.set(r.candidate_id, p);
    }
    p.fits.push({ mandate_id: r.mandate_id, label: `${r.client}, ${r.title}`, score: r.score, reasons: r.reasons ?? [], mine: r.mandate_owner === me });
    p.best = Math.max(p.best, r.score);
  }
  // Strongest fits first; among equals, whoever hasn't heard from us longest.
  const list = [...people.values()].sort((a, b) => b.best - a.best || b.quietDays - a.quietDays);
  for (const p of list) p.fits.sort((a, b) => b.score - a.score);

  const mandates = new Set(shown.map((r) => r.mandate_id)).size;
  const asked = list.filter((p) => p.fits.some((f) => f.reasons.some((r) => r.startsWith("Asked for")))).length;
  const quiet = list.filter((p) => p.quietDays >= 180).length;
  const mineCount = new Set(rows.filter(isMine).map((r) => r.candidate_id)).size;
  const allCount = new Set(rows.map((r) => r.candidate_id)).size;
  const known = withPractice.count ?? 0;
  const of = total.count ?? 0;

  const tab = (all: boolean, label: string, count: number) => (
    <Link
      href={all ? "/recall?who=all" : "/recall"}
      className={`state inline-flex h-8 items-center rounded-full px-3.5 text-[13px] font-medium transition-colors ${everyone === all ? "bg-ink text-surface" : "bg-surface text-ink ring-1 ring-line"}`}
    >
      {label} · {count}
    </Link>
  );

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
      <section className="min-w-0">
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {tab(false, "For me", mineCount)}
          {tab(true, "Everyone", allCount)}
        </div>
        {list.length ? (
          <ul className="space-y-3">
            {list.map((p) => (
              <RecallPerson key={p.id} p={{ id: p.id, name: p.name, line: p.line, phone: p.phone, last: p.last, fits: p.fits }} />
            ))}
          </ul>
        ) : (
          <Empty
            title={everyone ? "Nobody fits an open mandate yet" : "Nothing for you right now"}
            action={
              everyone ? null : (
                <Link href="/recall?who=all" className="text-[13px] font-medium text-accent underline underline-offset-2">
                  See everyone&apos;s
                </Link>
              )
            }
          >
            {everyone
              ? "When a mandate opens, or someone tells you the firms, cities and roles they want, the people who fit show up here."
              : "Nobody fits your mandates, and nobody you last spoke to fits anyone else's."}
          </Empty>
        )}
      </section>

      <aside className="space-y-3">
        <div className="rounded-3xl bg-hero p-5 text-on-hero">
          <p className="flex items-center gap-2 text-[12px] font-medium uppercase tracking-[0.04em] text-sage">
            <History size={14} strokeWidth={2} aria-hidden />
            Recall
          </p>
          <p className="mt-2 font-display text-[28px] leading-[1.1]">
            {list.length
              ? `${list.length} ${list.length === 1 ? "person" : "people"} you already know ${list.length === 1 ? "fits" : "fit"} ${mandates === 1 ? "an open mandate" : `${mandates} open mandates`}.`
              : "Nobody to call back yet."}
          </p>
          {asked || quiet ? (
            <p className="mt-2 text-[13px] opacity-75">
              {[asked ? `${asked} asked for that firm by name.` : null, quiet ? `${quiet} haven't heard from you in 6 months or more.` : null].filter(Boolean).join(" ")}
            </p>
          ) : null}
        </div>
        {of && known / of < 0.5 ? (
          <div className="rounded-3xl bg-sand p-5 text-[13px]">
            <p className="font-semibold">Recall can only match what it knows</p>
            <p className="mt-1 text-ink/70">
              {BRAND_NAME} has a practice area for {known.toLocaleString("en-IN")} of your {of.toLocaleString("en-IN")} candidates, and the rest can&apos;t be matched
              yet. Pick their practice when you call them or check their CV in Intake, and more of them turn up here.
            </p>
          </div>
        ) : null}
        <p className="px-1 text-[12px] text-muted">
          &ldquo;Not a fit&rdquo; is for the whole team: that person isn&apos;t suggested for that mandate again (Undo takes it back). Adding someone puts them at Yet to speak.
        </p>
      </aside>
    </div>
  );
}

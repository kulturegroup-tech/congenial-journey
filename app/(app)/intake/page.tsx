import type { Metadata } from "next";
import { Suspense } from "react";
import { LoaderCircle, PenTool, Scale, ShieldCheck } from "lucide-react";
import Link from "@/components/fast-link";
import { ButtonLink } from "@/components/form";
import { RowLink } from "@/components/row-link";
import { Avatar, Badge, Card, Empty, Page, PageHeader, Table, TableSkeleton } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { getSession, getTeamNames } from "@/lib/auth/member";
import { cvReaderKeySet } from "@/lib/ai/cv-reader";
import { pqeYears, type CvExtract } from "@/lib/cv-extract";
import { ago, formatPqe } from "@/lib/format";
import { profileUrl } from "@/lib/linkedin";
import { BRAND_NAME } from "@/lib/brand";
import { findMatches, fromLabel, isStrong, openRolesThatFit, type Fit, type Match } from "@/lib/intake";
import { googleConfig } from "@/lib/google/server";
import { DiscardButton, IntakeSources, ReadButton, RestoreButton } from "./widgets";

export const metadata: Metadata = { title: "Intake" };

const STUCK_MS = 3 * 60 * 1000;
/** A read that started over 3 minutes ago and never finished (the tab closed, the server restarted). */
const stuck = (r: { status: string; updated_at: string }) => r.status === "reading" && Date.now() - new Date(r.updated_at).getTime() > STUCK_MS;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const weekAgo = () => new Date(Date.now() - WEEK_MS).toISOString();
/** Typing one candidate in by hand from a CV takes about this long; Intake's reading saves it. */
const MINUTES_PER_CANDIDATE = 4;
/** The conflict check and Recall run for this many of the newest rows ready to check; the rest when opened. */
const CHECK_AT_ONCE = 12;

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

export default function IntakePage({ searchParams }: { searchParams: SP }) {
  return (
    <>
      <PageHeader
        title="Intake"
        description="Drop anything, get a candidate. Intake reads it, checks for conflicts and finds the mandates they fit. You check and add."
      />
      <Page>
        <Suspense fallback={<TableSkeleton />}>
          <IntakeBody searchParams={searchParams} />
        </Suspense>
      </Page>
    </>
  );
}

const hours = (minutes: number) => (minutes < 60 ? `~${minutes} min` : `~${(minutes / 60).toFixed(1).replace(/\.0$/, "")} h`);

async function IntakeBody({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  // From the Covaro Clipper extension: the LinkedIn profile it was clicked on, or the PDF just saved.
  const from = profileUrl(one(sp.from)) ?? undefined;
  const pdf = one(sp.pdf).replace(/[^\w .()-]/g, "").slice(0, 80) || undefined;
  const show = one(sp.show) === "added" ? "added" : one(sp.show) === "discarded" ? "discarded" : "open";
  const since = weekAgo();
  const supabase = await createClient();
  const [{ data: settings }, session, team, open, cameIn, addedThisWeek, addedAll, discardedAll, list, active, gmailOn, gmailRun, gmailStates] = await Promise.all([
    supabase.from("settings").select("ai_cv_reading").eq("id", true).maybeSingle(),
    getSession(),
    getTeamNames(),
    supabase
      .from("cv_inbox")
      .select("id, file_name, status, extracted, error, uploaded_by, created_at, updated_at, source, profile_url, email_from")
      .in("status", ["uploaded", "reading", "ready", "failed"])
      .order("created_at", { ascending: false })
      .limit(300),
    supabase.from("cv_inbox").select("id", { count: "exact", head: true }).gte("created_at", since),
    supabase.from("cv_inbox").select("id, created_at, candidates(created_at)").eq("status", "saved").gte("updated_at", since).limit(1000),
    supabase.from("cv_inbox").select("id", { count: "exact", head: true }).eq("status", "saved"),
    supabase.from("cv_inbox").select("id", { count: "exact", head: true }).eq("status", "discarded"),
    show === "open"
      ? null
      : supabase
          .from("cv_inbox")
          .select("id, file_name, source, extracted, uploaded_by, updated_at, candidate_id, email_from, candidates(full_name)")
          .eq("status", show === "added" ? "saved" : "discarded")
          .order("updated_at", { ascending: false })
          .limit(50),
    // Open mandates, for "add the people in a LinkedIn list to…".
    supabase.from("v_mandate_board").select("id, client, title").eq("status", "active").order("client").order("title"),
    // CVs from a Gmail label: who has it on, and how the last look went.
    supabase.from("google_connections").select("member_id, gmail_label_name").eq("gmail_intake", true).eq("status", "connected"),
    supabase.from("intake_sync_state").select("last_run_at").eq("id", true).maybeSingle(),
    supabase.from("gmail_intake_state").select("member_id, last_error"),
  ]);
  const gmail = {
    ready: !!googleConfig(),
    on: (gmailOn.data ?? []).map((g) => ({ name: team[g.member_id] ?? "Someone", label: g.gmail_label_name ?? "a label" })),
    lastRun: gmailRun.data?.last_run_at ?? null,
    problem:
      (gmailStates.data ?? []).filter((g) => g.last_error && (gmailOn.data ?? []).some((o) => o.member_id === g.member_id)).map((g) => `${(team[g.member_id] ?? "Someone").split(" ")[0]}: ${g.last_error}`)[0] ?? null,
  };
  const mandates = (active.data ?? []).filter((m) => m.id).map((m) => ({ id: m.id!, label: `${m.client ?? ""}, ${m.title ?? ""}`, client: m.client ?? "the client" }));
  const isAdmin = session.state === "member" && session.member.is_admin;
  const on = !!settings?.ai_cv_reading;
  const keySet = cvReaderKeySet();
  // Being read right now first, then the newest.
  const rows = [...(open.data ?? [])].sort((a, b) => Number(b.status === "reading" && !stuck(b)) - Number(a.status === "reading" && !stuck(a)));
  const waiting = rows.filter((r) => r.status === "uploaded" || stuck(r)).map((r) => r.id);

  // The week in numbers. A CV added to someone already on file is a duplicate Intake kept out.
  const added = addedThisWeek.data ?? [];
  const keptOut = added.filter((r) => r.candidates?.created_at && new Date(r.candidates.created_at) < new Date(r.created_at)).length;
  const stats: [string, string][] = [
    [String(cameIn.count ?? 0), "came in this week"],
    [String(added.length - keptOut), "added as candidates"],
    [String(keptOut), "duplicates kept out"],
    [hours(added.length * MINUTES_PER_CANDIDATE), "of typing saved"],
  ];

  // Conflict check and Recall for the newest ones ready to check, all at once.
  const checked = new Map<string, { matches: Match[]; fits: Fit[] }>(
    await Promise.all(
      rows
        .filter((r) => r.status === "ready" && r.extracted)
        .slice(0, CHECK_AT_ONCE)
        .map(async (r) => {
          const x = r.extracted as Partial<CvExtract>;
          const [matches, fits] = await Promise.all([findMatches(supabase, x, r.profile_url), openRolesThatFit(supabase, x, 20)]);
          return [r.id, { matches, fits }] as const;
        }),
    ),
  );

  const tab = (key: typeof show, label: string, count: number | null) => (
    <Link
      href={key === "open" ? "/intake" : `/intake?show=${key}`}
      className={`state inline-flex h-8 items-center rounded-full px-3.5 text-[13px] font-medium transition-colors ${show === key ? "bg-ink text-surface" : "bg-surface text-ink ring-1 ring-line"}`}
    >
      {label}
      {count != null ? ` · ${count}` : ""}
    </Link>
  );

  return (
    <div className="space-y-6">
      {!on ? (
        <Empty
          title="Intake's reading is switched off"
          action={isAdmin ? <ButtonLink href="/settings#cv-reader" variant="primary">Turn it on in Settings</ButtonLink> : null}
        >
          {isAdmin
            ? "Switch it on and every CV or LinkedIn profile you bring in is read for you: name, contact details, firm, PQE, practice areas and a Brief, ready for your team to check."
            : "An admin can turn it on in Settings. Until then, add candidates by hand."}
        </Empty>
      ) : !keySet ? (
        <Card className="bg-warn-soft p-5 text-[14px] text-warn">
          Switched on, but reading isn&apos;t set up on the server yet, so nothing can be read. Priyanshi sets it up; nothing else is needed from you.
        </Card>
      ) : (
        <IntakeSources key={`${from ?? ""}|${pdf ?? ""}`} from={from} pdf={pdf} team={team} mandates={mandates} gmail={gmail} />
      )}

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {tab("open", "To check", rows.length)}
            {tab("added", "Added", addedAll.count ?? 0)}
            {tab("discarded", "Removed", discardedAll.count ?? 0)}
            {show === "open" && on && keySet && waiting.length > 1 ? <ReadButton ids={waiting} label={`Read all ${waiting.length} not read yet`} variant="secondary" /> : null}
          </div>
          <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
            {stats.map(([n, label]) => (
              <span key={label} className="whitespace-nowrap">
                <b className="text-[20px] font-semibold tabular-nums">{n}</b> <span className="text-[13px] text-muted">{label}</span>
              </span>
            ))}
          </div>
        </div>

        {show === "open" ? (
          rows.length ? (
            <Table head={["Candidate", "From", "PQE", "Conflict check", "Recall", "Brought in by", ""]}>
              {rows.map((r) => {
                const x = r.extracted as Partial<CvExtract> | null;
                const pqe = pqeYears(x?.qualified_on ?? null);
                const isStuck = stuck(r);
                const reading = r.status === "reading" && !isStuck;
                const c = checked.get(r.id);
                const strong = c?.matches.find(isStrong);
                const cells = (
                  <>
                    <td className="max-w-[20rem]">
                      {x?.full_name ? (
                        <span className="flex items-center gap-3">
                          <Avatar name={x.full_name} size={30} />
                          <span className="min-w-0">
                            <span className="block truncate font-semibold">{x.full_name}</span>
                            <span className="block truncate text-[12px] text-muted">{[x.designation, x.current_firm].filter(Boolean).join(" · ") || r.file_name}</span>
                          </span>
                        </span>
                      ) : (
                        <span className="flex items-center gap-3">
                          <span className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full bg-canvas text-muted">
                            {reading ? <LoaderCircle size={15} className="animate-spin" /> : <PenTool size={14} />}
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate font-medium">{r.file_name}</span>
                            <span className="block text-[12px] text-muted">
                              {reading ? (
                                "Intake is reading it…"
                              ) : r.status === "failed" ? (
                                <span className="text-danger">Couldn&apos;t read{r.error ? `: ${r.error}` : ""}</span>
                              ) : (
                                "Not read yet"
                              )}
                            </span>
                          </span>
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap text-[13px] text-muted">
                      {fromLabel(r.source, r.file_name)}
                      {r.email_from ? <span className="block max-w-[14rem] truncate text-[12px] text-faint">from {r.email_from}</span> : null}
                    </td>
                    <td className="whitespace-nowrap text-[13px]">{pqe != null ? formatPqe(pqe) : <span className="text-faint">—</span>}</td>
                    <td className="text-[13px]">
                      {!c ? (
                        <span className="text-faint">—</span>
                      ) : strong ? (
                        <Badge tone="warn">
                          <Scale size={12} strokeWidth={2} />
                          Matches {strong.full_name}
                        </Badge>
                      ) : c.matches.length ? (
                        <Badge>Similar name on file</Badge>
                      ) : (
                        <Badge tone="ok">
                          <ShieldCheck size={12} strokeWidth={2} />
                          Clear
                        </Badge>
                      )}
                    </td>
                    <td className="text-[13px]">
                      {!c ? (
                        <span className="text-faint">—</span>
                      ) : c.fits.length ? (
                        <Badge tone="accent">
                          Fits {c.fits.length} mandate{c.fits.length === 1 ? "" : "s"}
                        </Badge>
                      ) : (
                        <span className="text-faint">No open fit yet</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap text-[13px] text-muted">
                      {r.uploaded_by ? (team[r.uploaded_by] ?? "—") : "—"} · {ago(r.created_at)}
                    </td>
                    <td className="whitespace-nowrap text-right">
                      <span className="inline-flex items-center gap-1.5">
                        {r.status === "ready" ? (
                          <ButtonLink href={`/candidates/new?inbox=${r.id}`} size="sm" variant="primary">
                            Check and add
                          </ButtonLink>
                        ) : null}
                        {on && keySet && (r.status === "failed" || r.status === "uploaded" || isStuck) ? (
                          <ReadButton ids={[r.id]} label={r.status === "failed" ? "Try again" : "Read"} />
                        ) : null}
                        {r.status === "failed" ? (
                          <ButtonLink href={`/candidates/new?inbox=${r.id}`} size="sm" variant="ghost">
                            Add by hand
                          </ButtonLink>
                        ) : null}
                        {reading ? null : <DiscardButton id={r.id} name={x?.full_name ?? r.file_name} />}
                      </span>
                    </td>
                  </>
                );
                return r.status === "ready" ? (
                  <RowLink key={r.id} href={`/candidates/new?inbox=${r.id}`}>
                    {cells}
                  </RowLink>
                ) : (
                  <tr key={r.id}>{cells}</tr>
                );
              })}
            </Table>
          ) : (
            <Empty title="Nothing to check">CVs and profiles you bring in show up here until each one is added or removed.</Empty>
          )
        ) : list?.data?.length ? (
          <Table head={[show === "added" ? "Candidate" : "What came in", "From", "Brought in by", show === "added" ? "Added" : "Removed", ""]}>
            {list.data.map((r) => {
              const x = r.extracted as Partial<CvExtract> | null;
              const name = r.candidates?.full_name ?? x?.full_name ?? r.file_name;
              return (
                <tr key={r.id}>
                  <td className="max-w-[22rem]">
                    {show === "added" && r.candidate_id ? (
                      <Link href={`/candidates/${r.candidate_id}`} className="font-semibold hover:text-accent">
                        {name}
                      </Link>
                    ) : (
                      <span className="block truncate font-medium">{name}</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-[13px] text-muted">{fromLabel(r.source, r.file_name)}</td>
                  <td className="whitespace-nowrap text-[13px] text-muted">{r.uploaded_by ? (team[r.uploaded_by] ?? "—") : "—"}</td>
                  <td className="whitespace-nowrap text-[13px] text-muted">{ago(r.updated_at)}</td>
                  <td className="whitespace-nowrap text-right">{show === "discarded" ? <RestoreButton id={r.id} /> : null}</td>
                </tr>
              );
            })}
          </Table>
        ) : (
          <Empty title={show === "added" ? "Nothing added from Intake yet" : "Nothing removed"}>
            {show === "added" ? "Candidates added from a CV or profile show up here." : "Anything removed from Intake can be put back from here."}
          </Empty>
        )}
      </section>

      <p className="flex max-w-3xl items-start gap-2 text-[12px] text-muted">
        <ShieldCheck size={14} className="mt-px shrink-0" />
        <span>
          Files stay in your private storage. Pasted LinkedIn text is cleared after 7 days. {BRAND_NAME} never opens LinkedIn. AI can misread, so check every detail against
          the CV before adding.
        </span>
      </p>
    </div>
  );
}

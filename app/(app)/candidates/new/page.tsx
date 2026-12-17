import type { Metadata } from "next";
import { Suspense } from "react";
import { PenTool, ShieldCheck } from "lucide-react";
import Link from "@/components/fast-link";
import { ButtonLink } from "@/components/form";
import { Card, Empty, Page, PageHeader, TableSkeleton, Tile, TileRow } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { getFirmNames, getPracticeAreas, getTeam } from "@/lib/data/options";
import { cvNotes, pqeFromMonth, type CvExtract } from "@/lib/cv-extract";
import { isLinkedinSource } from "@/lib/cv-inbox";
import { gmailLink } from "@/lib/google/gmail-intake-core";
import { BRAND_NAME } from "@/lib/brand";
import { formatDate, formatPqe, formatPqeRange } from "@/lib/format";
import { aiMarks, findMatches, fitLevel, isStrong, openRolesThatFit } from "@/lib/intake";
import { CandidateForm, type CandidateValues } from "../candidate-form";
import { AttachInstead, CvPreview } from "@/app/(app)/intake/widgets";

export const metadata: Metadata = { title: "Add candidate" };

type SP = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";

const manualHeader = <PageHeader title="Add candidate" description="We check phone, email and LinkedIn against everyone we already have before saving." />;

export default function NewCandidatePage({ searchParams }: { searchParams: SP }) {
  // From Intake the header names the person, so the whole page waits for the data together.
  return (
    <Suspense
      fallback={
        <>
          {manualHeader}
          <Page>
            <TableSkeleton rows={4} />
          </Page>
        </>
      }
    >
      <NewForm searchParams={searchParams} />
    </Suspense>
  );
}

async function NewForm({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const inbox = one(sp.inbox);
  if (inbox) return <FromInbox id={inbox} />;
  const q = one(sp.q);
  // Prefill from a failed lookup: a URL becomes LinkedIn, digits become a phone, an @ becomes an email, anything else a name.
  const prefill = /linkedin\.com\/in\//i.test(q)
    ? { linkedin_url: q }
    : /^[+\d][\d\s\-()]{7,}$/.test(q)
      ? { phones: q }
      : q.includes("@")
        ? { emails: q }
        : { full_name: q };
  const [practices, firms, team] = await Promise.all([getPracticeAreas(), getFirmNames(), getTeam()]);
  return (
    <>
      {manualHeader}
      <Page>
        <CandidateForm values={prefill} practices={practices} firms={firms} team={team.filter((t) => t.active)} />
      </Page>
    </>
  );
}

async function FromInbox({ id }: { id: string }) {
  const supabase = await createClient();
  const [{ data: row }, practices, firms, team] = await Promise.all([
    supabase
      .from("cv_inbox")
      .select("id, file_path, file_name, status, extracted, candidate_id, updated_at, source, profile_url, pasted_text, pasted_cleared_at, uploaded_by, email_from, email_subject, email_thread_id, email_received_at")
      .eq("id", id)
      .maybeSingle(),
    getPracticeAreas(),
    getFirmNames(),
    getTeam(),
  ]);
  const back = { href: "/intake", label: "Intake" };
  if (!row || row.status === "discarded")
    return (
      <>
        <PageHeader title="Add candidate" back={back} />
        <Page>
          <Empty title="That isn't in Intake any more" action={<ButtonLink href="/intake">Back to Intake</ButtonLink>}>
            It may have been removed.
          </Empty>
        </Page>
      </>
    );
  if (row.status === "saved")
    return (
      <>
        <PageHeader title="Add candidate" back={back} />
        <Page>
          <Empty
            title="This one has already been added"
            action={row.candidate_id ? <ButtonLink href={`/candidates/${row.candidate_id}`} variant="primary">Open the candidate</ButtonLink> : null}
          />
        </Page>
      </>
    );

  const x = (row.extracted ?? null) as (Partial<CvExtract> & { read_at?: string }) | null;
  // A LinkedIn profile someone brought in: never filed as their CV, and they came from LinkedIn.
  const linkedin = isLinkedinSource(row.source);
  const values: CandidateValues = x
    ? {
        full_name: x.full_name ?? "",
        linkedin_url: row.profile_url ?? x.linkedin_url ?? null,
        current_firm: x.current_firm ?? null,
        designation: x.designation ?? null,
        practice_areas: x.practice_areas ?? [],
        pqe: pqeFromMonth(x.qualified_on ?? null),
        current_city: x.current_city ?? null,
        graduation_year: x.graduation_year ?? null,
        phones: (x.phones ?? []).join(", "),
        emails: (x.emails ?? []).join(", "),
        highlights: (x.highlights ?? []).join("\n"),
        notes: cvNotes({ education: [], work_history: [], ...x } as CvExtract, formatDate(x.read_at ?? row.updated_at)),
        source: linkedin ? "linkedin_outreach" : "inbound",
      }
    : { source: linkedin ? "linkedin_outreach" : "inbound", linkedin_url: row.profile_url ?? null };
  const [matches, fits] = x ? await Promise.all([findMatches(supabase, x, row.profile_url), openRolesThatFit(supabase, x)]) : [[], []];
  const strong = matches.some(isStrong);
  const what = linkedin ? "profile" : "CV";
  const marks = aiMarks(x, !!row.profile_url);
  const drafted = marks.drafted.filter((f) => f !== "notes").length;
  const checks = Object.keys(marks.checks).length;
  const preview = <CvPreview path={row.file_path} fileName={row.file_name} pasted={row.source === "linkedin_paste" ? (row.pasted_text ?? "") : undefined} />;
  // An emailed CV: who sent it, and the email itself, opened live in the Gmail it came to (never kept here).
  const mailbox = row.email_thread_id && row.uploaded_by
    ? (await supabase.from("google_connections").select("google_email").eq("member_id", row.uploaded_by).maybeSingle()).data?.google_email
    : null;
  const emailLink = gmailLink(mailbox, row.email_thread_id);

  return (
    <>
      <PageHeader
        title={x?.full_name || "Add candidate"}
        back={back}
        description={
          x ? (
            <span className="inline-flex flex-wrap items-center gap-x-1.5">
              <PenTool size={14} strokeWidth={2} className="text-draft-ink" aria-hidden />
              Intake drafted {drafted} detail{drafted === 1 ? "" : "s"} from {linkedin ? "their LinkedIn profile" : row.file_name}.
              {checks ? <b className="font-semibold text-warn">{checks === 1 ? "1 needs" : `${checks} need`} a look.</b> : " Check them against the " + what + "."}
            </span>
          ) : (
            `${linkedin ? "Their LinkedIn profile" : row.file_name} couldn't be read, so fill in the details from the ${what}.`
          )
        }
        actions={
          row.email_from || emailLink ? (
            <span className="max-w-sm text-right text-[13px] text-muted">
              Emailed {row.email_received_at ? formatDate(row.email_received_at) : ""}
              {row.email_from ? ` by ${row.email_from}` : ""}
              {row.email_subject ? <span className="block truncate">&ldquo;{row.email_subject}&rdquo;</span> : null}
              {emailLink ? (
                <a href={emailLink} target="_blank" rel="noreferrer" className="font-medium text-accent hover:underline">
                  Open the email in Gmail
                </a>
              ) : null}
            </span>
          ) : null
        }
      />
      <Page>
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(22rem,0.8fr)]">
          <div className="min-w-0 space-y-5">
            {x ? (
              matches.length ? (
                <Tile tone={strong ? "clay" : "sand"} title={strong ? `Conflict check: already in ${BRAND_NAME}` : `Conflict check: might already be in ${BRAND_NAME}`}>
                  <p className="mb-2 text-[13px] text-ink/70">
                    {linkedin
                      ? strong
                        ? "Update their record from this profile instead of creating them twice."
                        : "Someone with a similar name is on file. If it's the same person, update them instead."
                      : strong
                        ? "Add this CV to their profile instead of creating them twice."
                        : "Someone with a similar name is on file. If it's the same person, add the CV to them."}
                  </p>
                  {matches.map((m) => (
                    <TileRow key={m.id} className="flex-wrap justify-between">
                      <span className="min-w-0">
                        <Link href={`/candidates/${m.id}`} className="font-medium hover:text-accent">
                          {m.full_name}
                        </Link>
                        <span className="block text-[12px] text-muted">
                          {[m.current_firm, m.pqe_today != null ? formatPqe(m.pqe_today) : null, m.on.join(", ")].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <AttachInstead inboxId={row.id} candidateId={m.id} name={m.full_name} variant="outline" linkedin={linkedin} />
                    </TileRow>
                  ))}
                </Tile>
              ) : (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-ok-soft px-4 py-3 text-[13px]">
                  <span className="inline-flex items-center gap-2 font-semibold text-ok">
                    <ShieldCheck size={16} strokeWidth={2} aria-hidden />
                    Conflict check: clear.
                  </span>
                  <span className="text-ink/70">No one in {BRAND_NAME} has this phone, email or LinkedIn, and no close name match.</span>
                </div>
              )
            ) : null}

            {linkedin ? (
              <Card className="bg-accent-soft px-5 py-3.5 text-[13px] text-accent">
                A LinkedIn profile isn&apos;t their CV, so it isn&apos;t filed on their profile. Ask them for their CV before you share it with a client.
              </Card>
            ) : (
              <p className="text-[12px] text-muted">
                Dashed boxes were drafted by Intake; they turn solid when you change them. Adding the candidate files this CV on their profile.
              </p>
            )}

            {fits.length ? (
              <Tile tone="mist" title={`Recall · fits ${fits.length} open mandate${fits.length === 1 ? "" : "s"}`}>
                <p className="mb-2 text-[13px] text-ink/70">From what was read. Add them first, then put them on a mandate from its page.</p>
                {fits.map((f) => {
                  const level = fitLevel(f.score);
                  return (
                    <TileRow key={f.mandate_id} className="flex-wrap justify-between">
                      <span className="min-w-0">
                        <Link href={`/mandates/${f.mandate_id}`} className="font-medium hover:text-accent">
                          {f.title}
                        </Link>
                        <span className="block text-[12px] text-muted">
                          {[f.client, f.city, f.pqe_min != null || f.pqe_max != null ? formatPqeRange(f.pqe_min, f.pqe_max) : null].filter(Boolean).join(" · ")}
                        </span>
                        <span className="mt-1 flex flex-wrap gap-1">
                          {f.reasons.map((r) => (
                            <span key={r} className={`rounded-full px-2 py-0.5 text-[12px] ${r.startsWith("Asked for") ? "bg-accent-soft text-accent" : "bg-surface text-ink/70 ring-1 ring-line"}`}>
                              {r}
                            </span>
                          ))}
                        </span>
                      </span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[12px] font-medium ${level === "Strong" ? "bg-accent-soft text-accent" : level === "Good" ? "bg-surface text-ink ring-1 ring-line" : "text-muted"}`}
                      >
                        {level}
                      </span>
                    </TileRow>
                  );
                })}
              </Tile>
            ) : null}

            <details className="xl:hidden">
              <summary className="cursor-pointer text-[14px] font-medium text-accent">Show the {what}</summary>
              <div className="mt-3 h-[70vh]">{preview}</div>
            </details>

            <CandidateForm values={values} practices={practices} firms={firms} team={team.filter((t) => t.active)} inboxId={row.id} ai={marks} />
          </div>
          <aside className="hidden xl:block">
            <div className="sticky top-20 h-[calc(100vh-7rem)]">{preview}</div>
          </aside>
        </div>
      </Page>
    </>
  );
}

"use client";

import { useActionState, useState, type ReactNode } from "react";
import { AiTag, ButtonLink, Field, FormMessage, Input, Select, SubmitButton, Textarea, type AiMark } from "@/components/form";
import { AttachInstead } from "@/app/(app)/intake/widgets";
import { Card } from "@/components/ui";
import { CITIES } from "@/lib/constants";
import { saveCandidate } from "./actions";
import { PracticePicker, type Practice } from "@/components/practice";

export type CandidateValues = {
  id?: string;
  full_name?: string;
  linkedin_url?: string | null;
  current_firm?: string | null;
  designation?: string | null;
  practice_areas?: string[];
  pqe?: string;
  current_city?: string | null;
  preferred_cities?: string[];
  graduation_year?: number | null;
  current_ctc?: number | null;
  expected_ctc?: number | null;
  notice_period_days?: number | null;
  source?: string;
  owner_id?: string | null;
  review_note?: string | null;
  phones?: string;
  emails?: string;
  highlights?: string | null;
  notes?: string;
};

const toLakhs = (v: number | null | undefined) => (v == null ? "" : String(+(v / 100_000).toFixed(2)));

export function CandidateForm({
  values,
  practices,
  firms,
  team,
  inboxId,
  ai,
}: {
  values: CandidateValues;
  practices: Practice[];
  firms: string[];
  team: { id: string; full_name: string }[];
  /** Set when the details came from a CV in the inbox: saving files that CV on the new candidate. */
  inboxId?: string;
  /** From Intake: which fields the AI filled in, and which it couldn't (with why). */
  ai?: { drafted: string[]; checks: Record<string, string> };
}) {
  const [state, action] = useActionState(saveCandidate, null);
  const isNew = !values.id;
  const mark = (name: string): AiMark | undefined => (ai?.checks[name] ? { check: ai.checks[name] } : ai?.drafted.includes(name) ? "drafted" : undefined);

  return (
    <form action={action} className="max-w-4xl space-y-5">
      {values.id ? <input type="hidden" name="id" value={values.id} /> : null}
      {inboxId ? <input type="hidden" name="inbox_id" value={inboxId} /> : null}
      <FormMessage state={state} />
      {inboxId && state?.duplicateId && !state.error?.startsWith("Candidate added") ? <AttachInstead inboxId={inboxId} candidateId={state.duplicateId} /> : null}

      <Card className="grid gap-4 p-5 md:grid-cols-2">
        <Field label="Full name *" ai={mark("full_name")}>
          <Input name="full_name" required defaultValue={values.full_name ?? ""} autoFocus={isNew} />
        </Field>
        <Field label="LinkedIn URL" ai={mark("linkedin_url")}>
          <Input name="linkedin_url" defaultValue={values.linkedin_url ?? ""} placeholder="https://www.linkedin.com/in/…" />
        </Field>
        <Field label="Current firm" ai={mark("current_firm")} hint="Type to pick an existing firm; a new name is added as a firm.">
          <Input name="current_firm" list="firm-list" defaultValue={values.current_firm ?? ""} autoComplete="off" />
          <datalist id="firm-list">
            {firms.map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
        </Field>
        <Field label="Designation" ai={mark("designation")}>
          <Input name="designation" defaultValue={values.designation ?? ""} placeholder="Associate, Senior Associate…" />
        </Field>
        <Field label="PQE today" ai={mark("pqe")} hint="Years.months: 3.6 is 3 years 6 months. Kept current automatically.">
          <Input name="pqe" defaultValue={values.pqe ?? ""} placeholder="3.6" />
        </Field>
        <Field label="Graduation year" ai={mark("graduation_year")}>
          <Input name="graduation_year" type="number" min={1980} max={2040} defaultValue={values.graduation_year ?? ""} />
        </Field>
        <Field label="Current city" ai={mark("current_city")}>
          <Input name="current_city" list="city-list" defaultValue={values.current_city ?? ""} autoComplete="off" />
          <datalist id="city-list">
            {CITIES.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
        <Field label="Open to cities" hint="Comma-separated.">
          <Input name="preferred_cities" defaultValue={(values.preferred_cities ?? []).join(", ")} />
        </Field>
      </Card>

      <Card className="p-5">
        <AiBlock label="Practice areas" ai={mark("practice_areas")}>
          <PracticePicker practices={practices} name="practice_areas" defaultValue={values.practice_areas ?? []} />
        </AiBlock>
      </Card>

      {isNew ? (
        <Card className="grid gap-4 p-5 md:grid-cols-2">
          <Field label="Phone numbers" ai={mark("phones")} hint="Any format; separate two numbers with a comma. We check for duplicates.">
            <Input name="phones" defaultValue={values.phones ?? ""} placeholder="98xxxxxx01, +91 98xxx xxx02" />
          </Field>
          <Field label="Number came from">
            <Select name="phone_source" defaultValue={inboxId ? "cv" : "manual"}>
              <option value="manual">Candidate / our records</option>
              <option value="cv">Their CV</option>
              <option value="weekday">Weekday</option>
            </Select>
          </Field>
          <Field label="Emails" ai={mark("emails")} hint="Comma-separated.">
            <Input name="emails" defaultValue={values.emails ?? ""} />
          </Field>
        </Card>
      ) : null}

      <Card className="grid gap-4 p-5 md:grid-cols-3">
        <Field label="Current CTC (lakhs)">
          <Input name="current_ctc" inputMode="decimal" defaultValue={toLakhs(values.current_ctc)} placeholder="24" />
        </Field>
        <Field label="Expected CTC (lakhs)">
          <Input name="expected_ctc" inputMode="decimal" defaultValue={toLakhs(values.expected_ctc)} placeholder="30" />
        </Field>
        <Field label="Notice period (days)">
          <Input name="notice_period_days" type="number" min={0} defaultValue={values.notice_period_days ?? ""} />
        </Field>
        <Field label="Source">
          <Select name="source" defaultValue={values.source ?? "linkedin_outreach"}>
            <option value="linkedin_outreach">LinkedIn outreach</option>
            <option value="inbound">Inbound email or DM</option>
            <option value="referral">Referral</option>
            <option value="other">Other</option>
          </Select>
        </Field>
        <Field label="Owner">
          <Select name="owner_id" defaultValue={values.owner_id ?? ""}>
            <option value="">Me</option>
            {team.map((t) => (
              <option key={t.id} value={t.id}>
                {t.full_name}
              </option>
            ))}
          </Select>
        </Field>
        {/* The short internal flag (import review, "Demo data") rides along unchanged. Notes have their own box. */}
        <input type="hidden" name="review_note" value={values.review_note ?? ""} />
      </Card>

      <Card className="p-5">
        <Field
          label="Brief"
          ai={mark("highlights")}
          hint={
            inboxId
              ? "3 or 4 lines on what stands out, one per line. Check them against the CV. They go on the cover page in front of the CV when you share it."
              : "3 or 4 lines on what stands out, one per line. Shown on their profile and on the cover page in front of their CV."
          }
        >
          <Textarea name="highlights" rows={4} defaultValue={values.highlights ?? ""} className="text-[14px] leading-relaxed" />
        </Field>
      </Card>

      {isNew ? (
        <Card className="p-5">
          <Field label="Notes" ai={mark("notes")} hint="Paste the call notes or anything worth remembering. You can add more on their profile later.">
            <Textarea name="notes" rows={inboxId ? 9 : 6} defaultValue={values.notes ?? ""} className="text-[14px] leading-relaxed" />
          </Field>
        </Card>
      ) : null}

      <div className="flex gap-2">
        <SubmitButton>{isNew ? "Add candidate" : "Save changes"}</SubmitButton>
        <ButtonLink href={values.id ? `/candidates/${values.id}` : "/candidates"} variant="ghost">
          Cancel
        </ButtonLink>
      </div>
    </form>
  );
}

/** A block the AI may have filled (the practice picker): the same mark as a Field, until it's changed. */
function AiBlock({ label, ai, children }: { label: string; ai?: AiMark; children: ReactNode }) {
  const [edited, setEdited] = useState(false);
  const mark = ai && !edited ? (ai === "drafted" ? "drafted" : "check") : undefined;
  return (
    <div data-ai-block={mark} onInputCapture={ai ? () => setEdited(true) : undefined} onClickCapture={ai ? () => setEdited(true) : undefined}>
      <p className="mb-2 flex items-center justify-between gap-2 text-[13px] font-medium">
        <span>{label}</span>
        {ai ? <AiTag ai={ai} edited={edited} /> : null}
      </p>
      {mark === "check" && typeof ai === "object" ? <p className="-mt-1 mb-2 text-[12px] text-warn">{ai.check}</p> : null}
      {children}
    </div>
  );
}

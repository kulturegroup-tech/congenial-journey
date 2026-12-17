"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { useToast } from "@/components/toast";
import { createClient } from "@/lib/supabase/client";
import { Button, ButtonAnchor, Dialog, Field, FormMessage, Input, Select, SubmitButton, Textarea, TextButton } from "@/components/form";
import type { ActionState } from "@/lib/forms";
import { useSearchParams } from "next/navigation";
import { addPracticeArea, changeMyPin, disconnectGoogle, loadGmailLabels, saveFirmSettings, saveMember, setAiLimit, setCalendarSync, setCvReading, setGmailIntake, setLogo, setMemberActive } from "./actions";
import { pingCalendarSync } from "@/components/calendar-ping";
import { pingGmailIntake } from "@/components/gmail-ping";
import { BRAND_NAME } from "@/lib/brand";
import { formatDateTime } from "@/lib/format";

export function MemberDialog({ member }: { member?: { full_name: string; email: string; is_admin: boolean } }) {
  return (
    <Dialog
      title={member ? `Edit ${member.full_name}` : "Add team member"}
      trigger={(open) =>
        member ? (
          <TextButton onClick={open}>
            Edit / reset PIN
          </TextButton>
        ) : (
          <Button variant="primary" size="sm" onClick={open}>
            Add member
          </Button>
        )
      }
    >
      {() => <MemberForm member={member} />}
    </Dialog>
  );
}

function MemberForm({ member }: { member?: { full_name: string; email: string; is_admin: boolean } }) {
  const [state, action] = useActionState(saveMember, null);
  return (
    <form action={action} className="space-y-3">
      <FormMessage state={state} />
      <Field label="Name">
        <Input name="full_name" required defaultValue={member?.full_name ?? ""} autoFocus />
      </Field>
      <Field label="Email" hint={member ? undefined : "They sign in with this. Google sign-in works too once it's switched on."}>
        <Input name="email" type="email" required defaultValue={member?.email ?? ""} readOnly={!!member} />
      </Field>
      <Field label={member ? "New PIN (leave blank to keep)" : "PIN"} hint="6 to 12 digits. Tell them in person or on a call, not over email.">
        <Input name="pin" inputMode="numeric" pattern="[0-9]{6,12}" required={!member} autoComplete="off" />
      </Field>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" name="is_admin" defaultChecked={member?.is_admin} /> Admin (can manage the team, delete, change settings)
      </label>
      <SubmitButton>Save</SubmitButton>
    </form>
  );
}

export function ActiveToggle({ id, active }: { id: string; active: boolean }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        disabled={pending}
        onClick={() => start(async () => setErr((await setMemberActive(id, !active)).error ?? null))}
        className={`text-[12px] hover:underline ${active ? "text-muted" : "text-accent"}`}
      >
        {pending ? "…" : active ? "Deactivate" : "Reactivate"}
      </button>
      {err ? <span className="ml-1 text-[12px] text-danger">{err}</span> : null}
    </>
  );
}

export function PinForm() {
  const [state, action] = useActionState(async (s: ActionState, fd: FormData) => changeMyPin(s, fd), null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-3">
      <Field label="New PIN">
        <Input name="pin" type="password" inputMode="numeric" pattern="[0-9]{6,12}" required className="w-40" autoComplete="new-password" />
      </Field>
      <Field label="Again">
        <Input name="pin2" type="password" inputMode="numeric" required className="w-40" autoComplete="new-password" />
      </Field>
      <SubmitButton>Change PIN</SubmitButton>
      <div className="w-full">
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export type FirmSettings = {
  firm_name: string;
  address: string | null;
  gstin: string | null;
  bank_details: string | null;
  invoice_prefix: string;
  next_invoice_serial: number;
  invoice_fy: string | null;
  monthly_joining_target?: number;
  gst_rate: number;
  sac_code: string;
  stale_after_working_days: number;
  default_cooling_off_months: number;
  default_resume_validity_months: number;
};

export function FirmForm({ s, canEdit }: { s: FirmSettings; canEdit: boolean }) {
  const [state, action] = useActionState(saveFirmSettings, null);
  return (
    <form action={action} className="space-y-4">
      <fieldset disabled={!canEdit} className="space-y-4">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Firm name">
            <Input name="firm_name" defaultValue={s.firm_name} />
          </Field>
          <Field label="GSTIN" hint="Its first two digits are your state: clients in the same state are billed CGST + SGST, others IGST.">
            <Input name="gstin" defaultValue={s.gstin ?? ""} className="font-mono uppercase" maxLength={15} />
          </Field>
          <Field label="Address (printed on invoices)">
            <Textarea name="address" rows={3} defaultValue={s.address ?? ""} />
          </Field>
          <Field label="Bank details (printed on invoices)">
            <Textarea name="bank_details" rows={3} defaultValue={s.bank_details ?? ""} placeholder={"Account name\nBank, branch\nA/c no.\nIFSC"} />
          </Field>
        </div>
        <div className="grid gap-4 md:grid-cols-4">
          <Field label="Invoice prefix">
            <Input name="invoice_prefix" defaultValue={s.invoice_prefix} />
          </Field>
          <Field
            label="Next invoice number"
            hint={`${s.invoice_fy ? `For ${s.invoice_fy}. ` : ""}Restarts at 1 every April. Numbers look like ${s.invoice_prefix}/2026-27/014.`}
          >
            <Input name="next_invoice_serial" type="number" min={1} defaultValue={s.next_invoice_serial} />
          </Field>
          <Field label="GST %">
            <Input name="gst_rate" inputMode="decimal" defaultValue={s.gst_rate} />
          </Field>
          <Field label="SAC code">
            <Input name="sac_code" defaultValue={s.sac_code} />
          </Field>
        </div>
        <div className="grid gap-4 md:grid-cols-4">
          <Field label="Mandate goes quiet after (working days)">
            <Input name="stale_after_working_days" type="number" min={1} defaultValue={s.stale_after_working_days} />
          </Field>
          <Field label="Default cooling-off (months)" hint="When a client has no agreement yet.">
            <Input name="default_cooling_off_months" type="number" min={0} defaultValue={s.default_cooling_off_months} />
          </Field>
          <Field label="Joinings target each month" hint="Shown on Today for the whole team.">
            <Input name="monthly_joining_target" type="number" min={0} defaultValue={s.monthly_joining_target ?? 5} />
          </Field>
          <Field label="Default resume validity (months)">
            <Input name="default_resume_validity_months" type="number" min={0} defaultValue={s.default_resume_validity_months} />
          </Field>
        </div>
      </fieldset>
      <FormMessage state={state} />
      {canEdit ? <SubmitButton>Save</SubmitButton> : <p className="text-[13px] text-muted">Only an admin can change these.</p>}
    </form>
  );
}

export function PracticeAreaForm() {
  const [state, action] = useActionState(addPracticeArea, null);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <Field label="Add a practice area">
        <Input name="name" className="w-64" />
      </Field>
      <SubmitButton variant="secondary">Add</SubmitButton>
      <div className="w-full">
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function CvReadingSwitch({ on, canEdit }: { on: boolean; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <span className="inline-flex items-center gap-3">
      <Button
        size="sm"
        variant={on ? "outline" : "primary"}
        disabled={!canEdit || pending}
        onClick={() => start(async () => setErr((await setCvReading(!on)).error ?? null))}
      >
        {pending ? "Saving…" : on ? "Turn off" : "Turn on"}
      </Button>
      {err ? <span className="text-[12px] text-danger">{err}</span> : null}
    </span>
  );
}

/** The monthly AI limit, in dollars. Admins change it; everyone sees it. */
export function AiLimitForm({ limit, canEdit }: { limit: number | null; canEdit: boolean }) {
  const [value, setValue] = useState(limit != null ? String(limit) : "");
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<{ ok?: boolean; text: string } | null>(null);
  if (!canEdit) return <p className="text-[13px] text-muted">{limit != null ? `Limit: $${limit} a month. An admin can change it.` : "No monthly limit. An admin can set one."}</p>;
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await setAiLimit(value);
          setMsg(r.error ? { text: r.error } : { ok: true, text: value.trim() ? "Limit saved." : "No limit now." });
        });
      }}
    >
      <label className="text-[13px] text-muted" htmlFor="ai-limit">
        Monthly limit, $
      </label>
      <Input id="ai-limit" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="No limit" className="w-28" />
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
      {msg ? <span className={`text-[12px] ${msg.ok ? "text-ok" : "text-danger"}`}>{msg.text}</span> : null}
    </form>
  );
}

/** The firm's logo for CV cover pages. Uploaded straight to private storage; only admins change it. */
export function LogoForm({ path, canEdit }: { path: string | null; canEdit: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();

  useEffect(() => {
    if (!path) return;
    let objectUrl: string | null = null;
    let live = true;
    createClient()
      .storage.from("branding")
      .download(path)
      .then(({ data }) => {
        if (!live || !data) return;
        objectUrl = URL.createObjectURL(data);
        setUrl(objectUrl);
      });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);

  async function upload(file: File) {
    setErr(null);
    if (!/^image\/(png|jpeg)$/.test(file.type)) return setErr("Use a PNG or JPG file.");
    if (file.size > 2 * 1024 * 1024) return setErr("Use a file under 2 MB.");
    setBusy(true);
    const storage = createClient().storage.from("branding");
    const next = `logo-${crypto.randomUUID()}.${file.type === "image/png" ? "png" : "jpg"}`;
    const { error } = await storage.upload(next, file, { contentType: file.type });
    if (error) {
      setBusy(false);
      return setErr("Upload failed. Check the internet and try again.");
    }
    const r = await setLogo(next);
    setBusy(false);
    if (r.error) return setErr(r.error);
    if (path) await storage.remove([path]); // the old one; harmless if it fails
    toast({ message: "Logo updated. New Briefs use it." });
  }

  async function remove() {
    if (!path) return;
    setBusy(true);
    const r = await setLogo(null);
    setBusy(false);
    if (r.error) return setErr(r.error);
    setUrl(null);
    toast({
      message: "Logo removed. Briefs show the firm name instead.",
      action: { label: "Undo", onClick: async () => void (await setLogo(path)) },
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-5">
      <div className="flex h-20 w-64 items-center justify-center rounded-2xl bg-canvas p-3">
        {path && url ? (
          // eslint-disable-next-line @next/next/no-img-element -- a private file shown from a blob URL
          <img src={url} alt="Firm logo" className="max-h-full max-w-full object-contain" />
        ) : (
          <span className="text-[13px] text-faint">{path ? "Loading…" : "No logo yet"}</span>
        )}
      </div>
      <div className="space-y-2 text-[13px]">
        <p className="max-w-md text-muted">
          Goes at the top of the Brief, the one page put in front of a shared CV. PNG or JPG under 2 MB; a wide version on a white or clear background looks best.
        </p>
        {canEdit ? (
          <div className="flex items-center gap-2">
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) upload(f);
              }}
            />
            <Button size="sm" variant="primary" disabled={busy} onClick={() => input.current?.click()}>
              {busy ? "Saving…" : path ? "Replace logo" : "Upload logo"}
            </Button>
            {path ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={remove}>
                Remove
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="text-[12px] text-muted">An admin can change it.</p>
        )}
        {err ? <p className="text-[12px] text-danger">{err}</p> : null}
      </div>
    </div>
  );
}

const GOOGLE_NOTES: Record<string, { text: string; ok?: boolean }> = {
  connected: { text: "Google is connected.", ok: true },
  denied: { text: "Google wasn't connected: the permission screen was closed or refused." },
  expired: { text: "That took too long or came from another tab. Press Connect Google again." },
  "wrong-account": { text: "That was a different Google account. Connect the Google account for your work email." },
  "missing-access": { text: "Some boxes on Google's screen were unticked. Connect again and leave them all ticked." },
  "not-set-up": { text: "Google isn't set up for this workspace yet." },
  "not-on-team": { text: "Only team members can connect Google." },
  failed: { text: "Couldn't connect Google. Try again." },
};

/** Settings → Google: connect, reconnect or disconnect your own account. */
export function GoogleConnect({
  ready,
  mine,
  lastSync,
}: {
  ready: boolean;
  mine: { google_email: string; status: string; connected_at: string; calendar_sync: boolean } | null;
  lastSync: { at: string | null; error: string | null };
}) {
  const note = GOOGLE_NOTES[useSearchParams().get("google") ?? ""];
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const connected = mine?.status === "connected";
  return (
    <div className="space-y-2 text-[14px]">
      {note ? <p className={note.ok ? "text-ok" : "text-danger"}>{note.text}</p> : null}
      {connected ? (
        <div className="flex flex-wrap items-center gap-3">
          <span>
            Connected as <b>{mine.google_email}</b>
          </span>
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => start(async () => setErr((await disconnectGoogle()).error ?? null))}>
            {pending ? "Disconnecting…" : "Disconnect"}
          </Button>
        </div>
      ) : null}
      {connected ? (
        <div className="space-y-1">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={mine.calendar_sync}
              disabled={pending}
              onChange={(e) =>
                start(async () => {
                  const r = await setCalendarSync(e.target.checked);
                  setErr(r.error ?? null);
                  if (!r.error) pingCalendarSync(true);
                })
              }
            />
            Put my calls, interviews, follow-ups and joinings on my Google Calendar
          </label>
          <p className="pl-6 text-[12px] text-muted">
            {mine.calendar_sync ? "Changes in Covaro reach your calendar within about a minute, whenever anyone on the team has Covaro open. " : "Turning this off takes Covaro's upcoming events back off your calendar. "}
            {lastSync.at ? `Last synced ${formatDateTime(lastSync.at)}.` : ""}
            {lastSync.error ? <span className="text-warn"> {lastSync.error}</span> : null}
          </p>
        </div>
      ) : ready ? (
        <div className="flex flex-wrap items-center gap-3">
          <ButtonAnchor href="/api/google/connect" variant="primary" size="sm">
            {mine?.status === "broken" ? "Connect Google again" : "Connect Google"}
          </ButtonAnchor>
          {mine?.status === "broken" ? <span className="text-warn">Google stopped accepting the last connection.</span> : null}
        </div>
      ) : (
        <p className="text-muted">Not set up yet: the firm&apos;s Google admin does a one-time setup first (Priyanshi has the steps).</p>
      )}
      {err ? <p className="text-danger">{err}</p> : null}
    </div>
  );
}

/**
 * Settings → Google → CVs from a Gmail label: the person picks one of their own labels (read live from
 * their Gmail), and the PDF and Word files attached to mail there come into Intake by themselves.
 */
export function GmailIntakeForm({
  on,
  labelName,
  state,
  aiOn,
}: {
  on: boolean;
  labelName: string | null;
  state: { checked_at: string | null; brought_in: number; last_error: string | null } | null;
  aiOn: boolean;
}) {
  const [labels, setLabels] = useState<{ id: string; name: string }[] | null>(null);
  const [pick, setPick] = useState("");
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const load = () =>
    start(async () => {
      setErr(null);
      const r = await loadGmailLabels();
      if (r.error) return setErr(r.error);
      setLabels(r.labels ?? []);
      setPick(r.labels?.[0]?.id ?? "");
    });
  const save = (turnOn: boolean) =>
    start(async () => {
      setErr(null);
      const r = await setGmailIntake(turnOn, pick);
      if (r.error) return setErr(r.error);
      setLabels(null);
      if (turnOn) void pingGmailIntake(true);
    });

  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p className="font-medium">CVs from a Gmail label</p>
      {on && !labels ? (
        <>
          <p>
            On: PDF and Word files attached to mail in your label <b>{labelName ?? "—"}</b> come into Intake by themselves
            {aiOn ? " and are read there" : ""}.
          </p>
          <p className="text-[12px] text-muted">
            {state?.checked_at ? `Last checked ${formatDateTime(state.checked_at)}. ` : "Not checked yet. "}
            {state?.brought_in ? `${state.brought_in} brought in so far. ` : ""}
            {state?.last_error ? <span className="text-warn">{state.last_error}</span> : null}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={pending} onClick={load}>
              {pending ? "Opening Gmail…" : "Change label"}
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => save(false)}>
              Turn off
            </Button>
          </div>
        </>
      ) : labels ? (
        labels.length ? (
          <div className="flex flex-wrap items-center gap-2">
            <Select value={pick} onChange={(e) => setPick(e.target.value)} className="w-auto min-w-[14rem]" aria-label="Your Gmail label">
              {labels.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </Select>
            <Button size="sm" variant="primary" disabled={pending || !pick} onClick={() => save(true)}>
              {pending ? "Saving…" : on ? "Use this label" : "Turn on"}
            </Button>
            <Button size="sm" variant="ghost" disabled={pending} onClick={() => setLabels(null)}>
              Cancel
            </Button>
          </div>
        ) : (
          <p className="text-muted">You have no labels of your own in Gmail yet. Make one (say &ldquo;CVs&rdquo;), then come back.</p>
        )
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="secondary" disabled={pending} onClick={load}>
            {pending ? "Opening Gmail…" : "Choose a label"}
          </Button>
          <span className="text-[12px] text-muted">Off</span>
        </div>
      )}
      <p className="max-w-2xl text-[12px] text-muted">
        Make a label in Gmail (say &ldquo;CVs&rdquo;) and a Gmail filter that puts job applications in it. {BRAND_NAME} looks in that label only, never your
        other mail. It brings in the PDF and Word files attached, keeping who sent each one and the subject, never the email&apos;s text. New CVs
        arrive while anyone on the team has {BRAND_NAME} open; when nobody does, they come in the next time someone opens it.
      </p>
      {err ? <p className="text-danger">{err}</p> : null}
    </div>
  );
}

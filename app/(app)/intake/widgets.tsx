"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { FileText, ListChecks, Mail, Upload, UserRound } from "lucide-react";
import { BRAND_NAME } from "@/lib/brand";
import Link from "@/components/fast-link";
import { Button, ButtonLink, Input, Textarea } from "@/components/form";
import { LinkedinListButton } from "@/components/linkedin-list";
import { pingGmailIntake } from "@/components/gmail-ping";
import { useToast } from "@/components/toast";
import { navigateTo } from "@/components/nav-progress";
import { createClient } from "@/lib/supabase/client";
import { ago, formatPqe } from "@/lib/format";
import { htmlToText, ownerProfileUrl, profileUrl } from "@/lib/linkedin";
import { addPastedProfile, addToInbox, attachInboxCv, checkProfile, discardInboxCv, restoreInboxCv, type ProfileCheck } from "./actions";

const MAX_BYTES = 10 * 1024 * 1024;
const AT_ONCE = 3; // CVs read side by side; more only hits the Claude account's rate limit

/** Runs fn over items, n at a time. */
async function pool<T>(items: T[], n: number, fn: (item: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}

async function readOne(id: string): Promise<{ ok?: boolean; error?: string }> {
  try {
    const res = await fetch("/api/cv-inbox/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
    if (res.redirected) return { error: "You're signed out. Sign in again, then press Read." };
    const j = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (!res.ok || !j?.ok) return { error: j?.error ?? `Couldn't read it (error ${res.status}).` };
    return { ok: true };
  } catch {
    return { error: "Couldn't reach the server. Check the internet and try again." };
  }
}

/** Refreshes the list at most once a second while CVs finish reading. */
function useCalmRefresh() {
  const router = useRouter();
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return () => {
    const wait = Math.max(0, 1000 - (Date.now() - last.current));
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      last.current = Date.now();
      router.refresh();
    }, wait);
  };
}

type Item = { key: string; name: string; state: "waiting" | "uploading" | "reading" | "done" | "failed" | "skipped"; note?: string };

const stateText: Record<Item["state"], string> = {
  waiting: "Waiting",
  uploading: "Uploading…",
  reading: "Reading…",
  done: "Read",
  failed: "Couldn't read",
  skipped: "Not added",
};

/** Drop one CV or fifty. Each is uploaded, put in Intake and read, a few at a time. */
function useCvUploads() {
  const [items, setItems] = useState<Item[]>([]);
  const refresh = useCalmRefresh();
  const set = (key: string, patch: Partial<Item>) => setItems((all) => all.map((i) => (i.key === key ? { ...i, ...patch } : i)));

  async function take(files: File[]) {
    if (!files.length) return;
    const batch = files.map((f) => {
      const ext = f.name.toLowerCase().split(".").pop() ?? "";
      const key = crypto.randomUUID();
      const item: Item =
        ext === "doc"
          ? { key, name: f.name, state: "skipped", note: "Old Word file: save it as PDF or .docx first" }
          : ext !== "pdf" && ext !== "docx"
            ? { key, name: f.name, state: "skipped", note: "Only PDF and Word (.docx)" }
            : f.size > MAX_BYTES
              ? { key, name: f.name, state: "skipped", note: "Over 10 MB" }
              : { key, name: f.name, state: "waiting" };
      return { file: f, ext, item };
    });
    setItems((all) => [...batch.map((b) => b.item), ...all]);

    // 1. Upload straight to private storage (files never pass through the app server).
    const uploaded: { key: string; path: string; name: string; mime: string | null }[] = [];
    const storage = createClient().storage.from("candidate-files");
    await pool(
      batch.filter((b) => b.item.state === "waiting"),
      AT_ONCE,
      async (b) => {
        set(b.item.key, { state: "uploading" });
        const path = `inbox/${crypto.randomUUID()}.${b.ext}`;
        const { error } = await storage.upload(path, b.file, { contentType: b.file.type || undefined });
        if (error) set(b.item.key, { state: "failed", note: "Upload failed. Check the internet and try again." });
        else {
          uploaded.push({ key: b.item.key, path, name: b.file.name, mime: b.file.type || null });
          set(b.item.key, { state: "waiting", note: undefined });
        }
      },
    );
    if (!uploaded.length) return;

    // 2. Into Intake, so nothing is lost if this page is closed before they're all read.
    const added = await addToInbox(uploaded.map(({ path, name, mime }) => ({ path, name, mime })));
    if (added.error || !added.ids) {
      uploaded.forEach((u) => set(u.key, { state: "failed", note: added.error ?? "Couldn't add it to Intake." }));
      return;
    }
    refresh();

    // 3. Read, a few at a time. The list below fills in as each finishes.
    await pool(uploaded, AT_ONCE, async (u, i) => {
      const id = added.ids![i];
      if (!id) return set(u.key, { state: "failed", note: "Only PDF and Word files can be added." });
      set(u.key, { state: "reading" });
      const r = await readOne(id);
      set(u.key, r.ok ? { state: "done" } : { state: "failed", note: r.error });
      refresh();
    });
  }

  return { items, take };
}

function SourceIcon({ children }: { children: ReactNode }) {
  return <span className="grid h-9 w-9 place-items-center rounded-xl bg-surface text-accent">{children}</span>;
}

/**
 * The ways in: CVs, LinkedIn profiles, LinkedIn lists (a job post's comments, a search page), and a
 * Gmail label. Opened from the Clipper (?from= or &pdf=), the LinkedIn panel is already open.
 */
export type GmailStatus = { ready: boolean; on: { name: string; label: string }[]; lastRun: string | null; problem: string | null };

/** CVs from a Gmail label: who has it on, when it last looked, and Check now. Set up per person in Settings. */
function GmailTile({ gmail }: { gmail: GmailStatus }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    const r = await pingGmailIntake(true);
    setBusy(false);
    router.refresh();
    toast({
      message: !r
        ? "Couldn't reach the server. Try again."
        : r.skipped === "recent"
          ? "Checked a moment ago. Try again in a few seconds."
          : r.brought
            ? `${r.brought} new CV${r.brought === 1 ? "" : "s"} brought in${r.read ? `, ${r.read} read so far` : ""}.`
            : r.read
              ? `Nothing new in the label; ${r.read} read.`
              : "Nothing new in the label.",
    });
  };
  const who = gmail.on.map((p) => `${p.name.split(" ")[0]} (${p.label})`);
  return (
    <div className="flex min-h-[10.5rem] flex-col gap-2 rounded-3xl border-[1.5px] border-dashed border-accent/25 bg-clay/70 p-5">
      <SourceIcon>
        <Mail size={18} strokeWidth={1.75} />
      </SourceIcon>
      <p className="mt-1 text-[16px] font-semibold">A Gmail label</p>
      {gmail.on.length ? (
        <p className="text-[13px] text-muted">
          On for {who.length > 1 ? `${who.slice(0, -1).join(", ")} and ${who[who.length - 1]}` : who[0]}. CVs emailed there come in by themselves
          {gmail.lastRun ? `; last looked ${ago(gmail.lastRun)}` : ""}.{gmail.problem ? <span className="block text-warn">{gmail.problem}</span> : null}
        </p>
      ) : (
        <p className="text-[13px] text-muted">CVs emailed to a label in your Gmail come in here by themselves. Each person turns it on for their own mailbox.</p>
      )}
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        {gmail.on.length ? (
          <Button size="sm" variant="primary" disabled={busy} onClick={check}>
            {busy ? "Looking…" : "Check now"}
          </Button>
        ) : null}
        <ButtonLink href="/settings#google" size="sm" variant={gmail.on.length ? "ghost" : "outline"}>
          {gmail.on.length ? "Settings" : gmail.ready ? "Set it up" : "Connect Google first"}
        </ButtonLink>
      </div>
    </div>
  );
}

export function IntakeSources({
  from,
  pdf,
  team,
  mandates,
  gmail,
}: {
  from?: string;
  pdf?: string;
  team: Record<string, string>;
  mandates: { id: string; label: string; client: string }[];
  gmail: GmailStatus;
}) {
  const { items, take } = useCvUploads();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [linkedin, setLinkedin] = useState(!!(from || pdf));
  const busy = items.some((i) => i.state === "waiting" || i.state === "uploading" || i.state === "reading");
  const done = items.filter((i) => i.state === "done").length;
  const failed = items.filter((i) => i.state === "failed").length;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void take(Array.from(e.dataTransfer.files));
          }}
          className={`flex min-h-[10.5rem] flex-col gap-2 rounded-3xl border-[1.5px] border-dashed p-5 transition-colors ${over ? "border-accent bg-accent-soft" : "border-accent/25 bg-mist"}`}
        >
          <SourceIcon>
            <FileText size={18} strokeWidth={1.75} />
          </SourceIcon>
          <p className="mt-1 text-[16px] font-semibold">CVs</p>
          <p className="text-[13px] text-muted">PDF or Word (.docx), one or fifty at a time. Drop them here.</p>
          <input
            ref={input}
            type="file"
            multiple
            accept=".pdf,.docx,.doc,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            className="hidden"
            onChange={(e) => {
              void take(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
          <div className="mt-auto pt-1">
            <Button size="sm" variant="primary" onClick={() => input.current?.click()}>
              <Upload size={15} strokeWidth={2} />
              Choose files
            </Button>
          </div>
        </div>

        <div className={`flex min-h-[10.5rem] flex-col gap-2 rounded-3xl border-[1.5px] border-dashed p-5 transition-colors ${linkedin ? "border-accent bg-accent-soft" : "border-accent/25 bg-accent-soft/70"}`}>
          <SourceIcon>
            <UserRound size={18} strokeWidth={1.75} />
          </SourceIcon>
          <p className="mt-1 text-[16px] font-semibold">LinkedIn profiles</p>
          <p className="text-[13px] text-muted">Their own Save to PDF, or paste the page. {BRAND_NAME} never opens LinkedIn.</p>
          <div className="mt-auto pt-1">
            <Button size="sm" variant={linkedin ? "ghost" : "outline"} onClick={() => setLinkedin(!linkedin)}>
              {linkedin ? "Close" : "Bring one in"}
            </Button>
          </div>
        </div>

        <GmailTile gmail={gmail} />
        <div className="flex min-h-[10.5rem] flex-col gap-2 rounded-3xl border-[1.5px] border-dashed border-accent/25 bg-accent-soft/70 p-5">
          <SourceIcon>
            <ListChecks size={18} strokeWidth={1.75} />
          </SourceIcon>
          <p className="mt-1 text-[16px] font-semibold">LinkedIn lists</p>
          <p className="text-[13px] text-muted">The comments under your job post, or a page of search results. Paste it, tick who to add.</p>
          <div className="mt-auto pt-1">
            <LinkedinListButton label="Paste a list" size="sm" team={team} mandates={mandates} />
          </div>
        </div>
      </div>

      {linkedin ? <LinkedinIntake from={from} pdf={pdf} team={team} /> : null}

      {items.length ? (
        <div className="rounded-3xl bg-surface p-4 ring-1 ring-line shadow-card dark:shadow-none">
          <p className="mb-2 text-[13px] text-muted">
            {busy ? `Working on ${items.length} file${items.length === 1 ? "" : "s"}. You can keep using ${BRAND_NAME} in another tab.` : `${done} read${failed ? `, ${failed} couldn't be read` : ""}. Check each one below.`}
          </p>
          <ul className="max-h-56 space-y-1 overflow-y-auto text-[13px]">
            {items.map((i) => (
              <li key={i.key} className="flex items-baseline justify-between gap-3">
                <span className="flex min-w-0 items-center gap-2">
                  <FileText size={14} className="shrink-0 text-faint" />
                  <span className="truncate">{i.name}</span>
                </span>
                <span className={`shrink-0 text-right ${i.state === "failed" || i.state === "skipped" ? "text-danger" : i.state === "done" ? "text-ok" : "text-muted"}`}>
                  {stateText[i.state]}
                  {i.note ? <span className="block text-[12px]">{i.note}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** Puts something removed from Intake back. */
export function RestoreButton({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const r = await restoreInboxCv(id);
        setBusy(false);
        if (r.error) toast({ message: r.error });
      }}
    >
      {busy ? "Putting back…" : "Put back"}
    </Button>
  );
}

/** Read (or read again) CVs already in the inbox. */
export function ReadButton({ ids, label = "Read", variant = "outline" }: { ids: string[]; label?: string; variant?: "outline" | "secondary" | "ghost" }) {
  const [progress, setProgress] = useState<string | null>(null);
  const toast = useToast();
  const refresh = useCalmRefresh();
  return (
    <Button
      size="sm"
      variant={variant}
      disabled={!!progress || !ids.length}
      onClick={async () => {
        let n = 0;
        let lastError: string | undefined;
        setProgress(ids.length > 1 ? `Reading 0 of ${ids.length}…` : "Reading…");
        await pool(ids, AT_ONCE, async (id) => {
          const r = await readOne(id);
          if (r.error) lastError = r.error;
          n++;
          if (ids.length > 1) setProgress(`Reading ${n} of ${ids.length}…`);
          refresh();
        });
        setProgress(null);
        if (lastError) toast({ message: ids.length > 1 ? `Some couldn't be read: ${lastError}` : lastError });
      }}
    >
      {progress ?? label}
    </Button>
  );
}

export function DiscardButton({ id, name }: { id: string; name: string }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const r = await discardInboxCv(id);
        setBusy(false);
        if (r.error) return toast({ message: r.error });
        toast({
          message: `Removed ${name} from Intake.`,
          action: {
            label: "Undo",
            onClick: async () => {
              const u = await restoreInboxCv(id);
              if (u.error) toast({ message: u.error });
            },
          },
        });
      }}
    >
      {busy ? "Removing…" : "Remove"}
    </Button>
  );
}

/** The CV is someone we already have: file it on their profile instead of creating a new person. */
export function AttachInstead({
  inboxId,
  candidateId,
  name,
  variant = "secondary",
  linkedin = false,
}: {
  inboxId: string;
  candidateId: string;
  name?: string | null;
  variant?: "secondary" | "outline";
  /** A LinkedIn profile, not a CV: it updates them, and isn't filed. */
  linkedin?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const router = useRouter();
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        variant={variant}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          const r = await attachInboxCv(inboxId, candidateId);
          if (r.error) {
            setErr(r.error);
            setBusy(false);
            return;
          }
          navigateTo(router, `/candidates/${candidateId}`);
        }}
      >
        {busy
          ? linkedin
            ? "Updating…"
            : "Attaching…"
          : linkedin
            ? `This is ${name ? name.split(" ")[0] : "them"}: update them`
            : name
              ? `Add this CV to ${name.split(" ")[0]}`
              : "Add this CV to them instead"}
      </Button>
      {err ? <span className="text-[12px] text-danger">{err}</span> : null}
    </span>
  );
}

/**
 * The CV beside the form, so every detail can be checked against it. A pasted LinkedIn profile comes
 * as its text (empty once it has been cleared after 7 days); everything else is a file in storage.
 */
export function CvPreview({ path, fileName, pasted }: { path: string | null; fileName: string; pasted?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const isPdf = /\.pdf$/i.test(fileName);
  const isPaste = pasted !== undefined;

  useEffect(() => {
    if (isPaste || !path) return;
    let objectUrl: string | null = null;
    let live = true;
    createClient()
      .storage.from("candidate-files")
      .download(path)
      .then(({ data, error }) => {
        if (!live) return;
        if (error || !data) return setErr("Couldn't open the CV.");
        objectUrl = URL.createObjectURL(isPdf ? new Blob([data], { type: "application/pdf" }) : data);
        setUrl(objectUrl);
      });
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, isPdf, isPaste]);

  if (isPaste)
    return (
      <div className="h-full min-h-[24rem] overflow-y-auto rounded-2xl bg-surface p-5 ring-1 ring-line">
        <p className="mb-2 text-[12px] font-medium uppercase tracking-wide text-muted">Pasted from LinkedIn</p>
        {pasted ? (
          <pre className="whitespace-pre-wrap font-sans text-[13px] leading-relaxed">{pasted}</pre>
        ) : (
          <p className="text-[13px] text-muted">What was pasted has been cleared: pastes are kept for 7 days.</p>
        )}
      </div>
    );
  if (err) return <p className="text-[13px] text-danger">{err}</p>;
  if (!path) return <p className="text-[13px] text-muted">No file.</p>;
  if (!url) return <div className="h-full min-h-[24rem] animate-pulse rounded-2xl bg-line/50" />;
  if (isPdf) return <iframe src={url} title={`CV: ${fileName}`} className="h-full min-h-[24rem] w-full rounded-2xl bg-white" />;
  return (
    <div className="space-y-2 text-[13px]">
      <p className="text-muted">Word files can&apos;t be shown here.</p>
      <a href={url} download={fileName} className="font-medium text-accent underline underline-offset-2">
        Download {fileName}
      </a>
    </div>
  );
}

/**
 * From LinkedIn: a person brings the profile in; Covaro never opens LinkedIn itself. Three ways, all
 * ending on the usual check-and-add page: the profile's address alone (is this person already here?),
 * LinkedIn's own Save to PDF dropped in, or the page copied and pasted. The Covaro Clipper extension
 * opens this with ?from=<profile address> (and &pdf=<file name> once a Save to PDF has downloaded).
 */
export function LinkedinIntake({ from, pdf, team }: { from?: string; pdf?: string; team: Record<string, string> }) {
  const router = useRouter();
  const fileInput = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState(from ?? "");
  const [check, setCheck] = useState<ProfileCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [paste, setPaste] = useState("");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function runCheck(raw: string) {
    setErr(null);
    if (!raw.trim()) return setCheck(null);
    setChecking(true);
    const r = await checkProfile(raw);
    setChecking(false);
    if (r.error) return setErr(r.error);
    setCheck(r.check ?? null);
    if (r.check) setUrl(r.check.url);
  }

  // Opened from the extension on someone's profile: answer "already here?" straight away.
  const asked = useRef(false);
  useEffect(() => {
    if (from && !asked.current) {
      asked.current = true;
      void runCheck(from);
    }
  }, [from]);

  /** Read it, then straight to the check-and-add page. */
  async function readAndOpen(id: string) {
    setBusy("Reading the profile…");
    const r = await readOne(id);
    if (r.error) {
      setBusy(null);
      setErr(`${r.error} It's in the list below; you can add them by hand from there.`);
      router.refresh();
      return;
    }
    navigateTo(router, `/candidates/new?inbox=${id}`);
  }

  async function takePdf(file: File | undefined) {
    setErr(null);
    if (!file) return;
    if (!/\.pdf$/i.test(file.name)) return setErr("LinkedIn's Save to PDF gives a PDF: drop that file here.");
    if (file.size > MAX_BYTES) return setErr("That file is over 10 MB.");
    setBusy("Uploading…");
    const path = `inbox/${crypto.randomUUID()}.pdf`;
    const { error } = await createClient().storage.from("candidate-files").upload(path, file, { contentType: "application/pdf" });
    if (error) {
      setBusy(null);
      return setErr("Upload failed. Check the internet and try again.");
    }
    const added = await addToInbox([{ path, name: file.name, mime: "application/pdf" }], { source: "linkedin_pdf", profileUrl: profileUrl(url) });
    const id = added.ids?.[0];
    if (added.error || !id) {
      setBusy(null);
      return setErr(added.error ?? "Couldn't add it to Intake.");
    }
    await readAndOpen(id);
  }

  async function takePaste() {
    setErr(null);
    setBusy("Saving what you pasted…");
    const r = await addPastedProfile({ text: paste, profileUrl: profileUrl(url) });
    if (r.error || !r.id) {
      setBusy(null);
      return setErr(r.error ?? "Couldn't keep what you pasted.");
    }
    await readAndOpen(r.id);
  }

  const m = check?.match;
  return (
    <section className="rounded-3xl bg-surface p-5 ring-1 ring-line shadow-card dark:shadow-none">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[16px] font-semibold">From LinkedIn</h2>
        <p className="text-[12px] text-muted">You bring the profile in; Intake reads it; you check and add.</p>
      </div>

      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void runCheck(url);
        }}
      >
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="Their LinkedIn address: linkedin.com/in/…"
          className="min-w-[18rem] flex-1"
          aria-label="LinkedIn profile address"
        />
        <Button type="submit" size="sm" variant="secondary" disabled={checking || !url.trim()}>
          {checking ? "Checking…" : `Already in ${BRAND_NAME}?`}
        </Button>
      </form>
      {check ? (
        m ? (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-clay/60 px-4 py-2.5 text-[14px]">
            <span>
              Already in {BRAND_NAME}:{" "}
              <Link href={`/candidates/${m.id}`} className="font-semibold hover:text-accent">
                {m.full_name}
              </Link>
              <span className="text-muted">
                {" · "}
                {[
                  m.current_firm,
                  m.pqe_today != null ? formatPqe(m.pqe_today) : null,
                  m.owner_id ? `owner ${team[m.owner_id] ?? "—"}` : null,
                  m.last_called_at ? `last call ${ago(m.last_called_at)}` : "no call yet",
                  m.in_play ? `on ${m.in_play} mandate${m.in_play === 1 ? "" : "s"}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <span className="text-[12px] text-muted">A PDF or paste below updates them instead of adding them twice.</span>
          </div>
        ) : (
          <p className="mt-2.5 rounded-2xl bg-accent-soft px-4 py-2.5 text-[14px]">Not in {BRAND_NAME} yet. Bring the profile in below and Intake fills in the rest.</p>
        )
      ) : null}

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void takePdf(e.dataTransfer.files[0]);
          }}
          className={`flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-5 py-6 text-center transition-colors ${over || pdf ? "border-accent bg-accent-soft/60" : "border-line bg-side/50"}`}
        >
          <p className="text-[14px] font-medium">{pdf ? `Drop ${pdf} here` : "Drop their LinkedIn PDF"}</p>
          <p className="text-[12px] text-muted">
            {pdf ? "It's in Chrome's downloads: drag it in from there." : "On their profile: More (or Resources), then Save to PDF. LinkedIn allows 100 a month."}
          </p>
          <input
            ref={fileInput}
            type="file"
            accept=".pdf,application/pdf"
            className="hidden"
            onChange={(e) => {
              void takePdf(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <Button size="sm" variant="outline" disabled={!!busy} onClick={() => fileInput.current?.click()}>
            Choose the PDF
          </Button>
        </div>

        <div className="flex flex-col gap-2">
          <Textarea
            value={paste}
            rows={5}
            onChange={(e) => setPaste(e.target.value)}
            onPaste={(e) => {
              // The copied page also carries its links: they tell us whose profile it is.
              const html = e.clipboardData.getData("text/html");
              const plain = e.clipboardData.getData("text/plain");
              if (!plain && html) {
                e.preventDefault();
                setPaste(htmlToText(html));
              }
              const owner = ownerProfileUrl(html || plain);
              if (owner && !profileUrl(url)) {
                setUrl(owner);
                void runCheck(owner);
              }
            }}
            placeholder="…or paste the profile: on their LinkedIn page select everything (Ctrl or Cmd + A), copy, and paste here."
            aria-label="Pasted LinkedIn profile"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-muted">{paste ? `${paste.length.toLocaleString("en-IN")} characters` : ""}</span>
            <Button size="sm" variant="primary" disabled={!!busy || paste.trim().length < 200} onClick={() => void takePaste()}>
              Read it
            </Button>
          </div>
        </div>
      </div>

      {busy ? <p className="mt-3 text-[13px] text-accent">{busy}</p> : null}
      {err ? <p className="mt-3 text-[13px] text-danger">{err}</p> : null}
    </section>
  );
}

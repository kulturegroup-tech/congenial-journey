"use client";

import { useMemo, useState, type ReactNode } from "react";
import { ExternalLink, ListChecks, Mail, Phone } from "lucide-react";
import Link from "@/components/fast-link";
import { AiTag, Button, Dialog, Select, TextButton } from "@/components/form";
import { useToast } from "@/components/toast";
import { Avatar, Badge } from "@/components/ui";
import { BRAND_NAME } from "@/lib/brand";
import { ago, formatPqe } from "@/lib/format";
import { annotate, peopleCount, type ListEntry, type ListKind, type ListReply } from "@/lib/linkedin-list";
import { addPeopleFromList, undoPeopleFromList, type ListPick } from "@/app/(app)/mandates/actions";

// LinkedIn lists: someone copies the comments under a job post (or a page of search results) on
// LinkedIn and pastes them here. The page keeps the links that came with the copy, the server reads
// the people out and checks who is already here, and the person ticks who to add. Covaro never opens
// LinkedIn, and nothing pasted is kept.

type Mandate = { id: string; label: string; client: string };
type Reading = Extract<ListReply, { people: unknown }>;
const NEW = "new";

const fromWhere = (kind: ListKind) => (kind === "post_comments" ? "from the comments" : kind === "search_results" ? "from the search" : "in what you pasted");

/** Is this match the same person (LinkedIn, email or phone), or only the same name? */
const strong = (m: ListEntry["matches"][number]) => m.matched_on !== "name";

function firstPicks(people: ListEntry[]) {
  const picked = new Set<number>();
  const who: Record<number, string> = {};
  people.forEach((p, i) => {
    const sure = p.matches.find(strong);
    who[i] = sure?.candidate_id ?? NEW;
    if (sure && (sure.on_mandate || sure.deletion_requested || sure.blocked)) return;
    if (p.at_client) return;
    picked.add(i);
  });
  return { picked, who };
}

/** The button that opens it: "From LinkedIn" on a mandate, "Paste a list" in Intake. */
export function LinkedinListButton({
  label,
  variant = "outline",
  size = "md",
  ...rest
}: {
  label: string;
  variant?: "primary" | "secondary" | "outline";
  size?: "sm" | "md";
  mandate?: Mandate | null;
  mandates?: Mandate[];
  team: Record<string, string>;
}) {
  return (
    <LinkedinList
      {...rest}
      trigger={(open) => (
        <Button variant={variant} size={size} onClick={open}>
          <ListChecks size={size === "sm" ? 15 : 16} strokeWidth={1.9} />
          {label}
        </Button>
      )}
    />
  );
}

export function LinkedinList({
  mandate,
  mandates,
  team,
  trigger,
}: {
  /** On a mandate's page: everyone goes on it. */
  mandate?: Mandate | null;
  /** In Intake: pick a mandate first, or none. */
  mandates?: Mandate[];
  team: Record<string, string>;
  trigger: (open: () => void) => ReactNode;
}) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<string>(mandate?.id ?? "");
  const [reading, setReading] = useState<{ count: number } | null>(null);
  const [result, setResult] = useState<Reading | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [who, setWho] = useState<Record<number, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const chosen = mandate ?? mandates?.find((m) => m.id === target) ?? null;

  const reset = () => {
    setReading(null);
    setResult(null);
    setPicked(new Set());
    setWho({});
    setErr(null);
    setAdding(false);
  };

  async function take(html: string, plain: string) {
    setErr(null);
    const a = annotate(html || null, plain);
    if (a.text.length < 20) return setErr("That's too little to read. Copy the comments themselves and paste again.");
    setReading({ count: a.refs.length });
    try {
      const res = await fetch("/api/linkedin/list", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: a.text, refs: a.refs, cut: a.cut, mandateId: chosen?.id ?? null }),
      });
      if (res.redirected) throw new Error("You're signed out. Sign in again, then paste the list again.");
      const j = (await res.json().catch(() => null)) as ListReply | null;
      if (!j || "error" in j) throw new Error(j && "error" in j ? j.error : `Couldn't read the list (error ${res.status}).`);
      const first = firstPicks(j.people);
      setResult(j);
      setPicked(first.picked);
      setWho(first.who);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't reach the server. Check the internet and try again.");
    } finally {
      setReading(null);
    }
  }

  async function add(close: () => void) {
    if (!result || !picked.size) return;
    setAdding(true);
    const picks: ListPick[] = [...picked].sort((x, y) => x - y).map((i) => {
      const p = result.people[i];
      return {
        candidate_id: who[i] && who[i] !== NEW ? who[i] : null,
        name: p.name,
        url: p.url,
        headline: p.headline,
        designation: p.designation,
        firm: p.firm,
        city: p.city,
        comment: p.comment,
        emails: p.emails,
        phones: p.phones,
        pqe_years: p.pqe_years,
      };
    });
    const r = await addPeopleFromList(chosen?.id ?? null, result.kind, picks);
    setAdding(false);
    if (r.error) return setErr(r.error);
    const made = r.created?.length ?? 0;
    toast({
      message: `${peopleCount(r.count ?? picks.length)} added${chosen ? " to Yet to speak" : ` to ${BRAND_NAME}`}${made && chosen ? `, ${made} new to ${BRAND_NAME}` : ""}`,
      action: {
        label: "Undo",
        onClick: async () => {
          const u = await undoPeopleFromList(r.entries ?? [], r.created ?? []);
          toast({ message: u.error ?? (u.removed ? "Undone" : "Too late to undo. Drop them from the mandate instead.") });
        },
      },
    });
    close();
    reset();
  }

  const counts = useMemo(() => {
    const ps = result?.people ?? [];
    return {
      fresh: ps.filter((p) => !p.matches.some(strong)).length,
      known: ps.filter((p) => p.matches.some((m) => strong(m) && !m.on_mandate)).length,
      onIt: ps.filter((p) => p.matches.some((m) => strong(m) && m.on_mandate)).length,
      atClient: ps.filter((p) => p.at_client).length,
    };
  }, [result]);

  const title = result ? `${peopleCount(result.people.length)} ${fromWhere(result.kind)}` : "People from LinkedIn";

  return (
    <Dialog
      wide
      title={title}
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v && !adding) reset();
      }}
      trigger={(o) =>
        trigger(() => {
          reset();
          o();
        })
      }
    >
      {(close) =>
        !result ? (
          <div className="space-y-4">
            {mandates && !mandate ? (
              <label className="block">
                <span className="mb-1.5 block text-[13px] font-medium text-ink/80">Add them to</span>
                <Select value={target} onChange={(e) => setTarget(e.target.value)} disabled={!!reading}>
                  <option value="">No mandate: just add them to {BRAND_NAME}</option>
                  {mandates.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </Select>
              </label>
            ) : null}
            <div
              className={`relative rounded-3xl border-[1.5px] border-dashed p-6 transition-colors ${reading ? "border-accent bg-accent-soft" : "border-accent/25 bg-accent-soft/60 focus-within:border-accent"}`}
            >
              <textarea
                aria-label="Paste the LinkedIn comments or search results here"
                readOnly={!!reading}
                value=""
                onChange={() => undefined}
                onPaste={(e) => {
                  e.preventDefault();
                  if (reading) return;
                  void take(e.clipboardData.getData("text/html"), e.clipboardData.getData("text/plain"));
                }}
                className="absolute inset-0 h-full w-full cursor-text resize-none rounded-3xl bg-transparent p-6 text-transparent caret-accent outline-none"
              />
              <div className="pointer-events-none flex min-h-[11rem] flex-col justify-center gap-2">
                {reading ? (
                  <>
                    <p className="text-[20px] font-semibold text-accent">
                      Reading {reading.count ? peopleCount(reading.count) : "the list"}…
                    </p>
                    <p className="text-[13px] text-muted">
                      Picking out names, headlines and what they wrote, then checking who&apos;s already in {BRAND_NAME}. A long thread takes up to a minute.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="flex items-center gap-2 text-[16px] font-semibold">
                      <ListChecks size={18} strokeWidth={1.75} className="text-accent" />
                      Click here and paste (Ctrl or Cmd + V)
                    </p>
                    <ol className="list-decimal space-y-1 pl-5 text-[13px] text-muted">
                      <li>On your job post, click &ldquo;Load more comments&rdquo; until they all show.</li>
                      <li>Select from the first comment to the last, and copy. A page of search results works the same way.</li>
                      <li>Paste here. {chosen ? `Everyone you tick goes on ${chosen.label} at Yet to speak.` : `Everyone you tick is added to ${BRAND_NAME}.`}</li>
                    </ol>
                  </>
                )}
              </div>
            </div>
            {err ? <p className="rounded-2xl bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{err}</p> : null}
            <p className="text-[12px] text-muted">
              {BRAND_NAME} never opens LinkedIn: it reads only what you paste, and keeps only the people you add, with their LinkedIn address and what they wrote.
            </p>
          </div>
        ) : (
          <Review
            result={result}
            mandate={chosen}
            team={team}
            picked={picked}
            setPicked={setPicked}
            who={who}
            setWho={setWho}
            counts={counts}
            err={err}
            adding={adding}
            onAdd={() => void add(close)}
            onAgain={reset}
          />
        )
      }
    </Dialog>
  );
}

function Review({
  result,
  mandate,
  team,
  picked,
  setPicked,
  who,
  setWho,
  counts,
  err,
  adding,
  onAdd,
  onAgain,
}: {
  result: Reading;
  mandate: Mandate | null;
  team: Record<string, string>;
  picked: Set<number>;
  setPicked: (s: Set<number>) => void;
  who: Record<number, string>;
  setWho: (w: Record<number, string>) => void;
  counts: { fresh: number; known: number; onIt: number; atClient: number };
  err: string | null;
  adding: boolean;
  onAdd: () => void;
  onAgain: () => void;
}) {
  const people = result.people;
  const toggle = (i: number) => {
    const next = new Set(picked);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    setPicked(next);
  };
  const selectable = people.map((p, i) => i).filter((i) => !people[i].matches.some((m) => strong(m) && (m.on_mandate || m.deletion_requested)));

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
        {result.how === "ai" ? <AiTag /> : null}
        <span className="text-muted">
          {[
            counts.fresh ? `${counts.fresh} new` : null,
            counts.known ? `${counts.known} already in ${BRAND_NAME}` : null,
            counts.onIt ? `${counts.onIt} on this mandate` : null,
            counts.atClient && mandate ? `${counts.atClient} at ${mandate.client}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <span className="ml-auto flex gap-3">
          <TextButton onClick={() => setPicked(new Set(selectable))}>Tick all</TextButton>
          <TextButton onClick={() => setPicked(new Set())}>Untick all</TextButton>
        </span>
      </div>
      {result.note ? <p className="mb-3 rounded-2xl bg-warn-soft px-4 py-2.5 text-[13px] text-warn">{result.note}</p> : null}

      <ul className="space-y-1.5">
        {people.map((p, i) => {
          const sure = p.matches.find(strong);
          const maybes = p.matches.filter((m) => !strong(m));
          const locked = !!sure && (sure.on_mandate || sure.deletion_requested);
          const on = picked.has(i);
          return (
            <li key={`${p.slug ?? p.name}-${i}`}>
              <div className={`state state-ink flex items-start gap-3 overflow-hidden rounded-2xl px-3 py-2.5 transition-colors ${on ? "bg-accent-soft/70" : "bg-canvas"} ${locked ? "opacity-60" : ""}`}>
                <input
                  type="checkbox"
                  className="mt-2.5 accent-[var(--color-accent)]"
                  checked={on}
                  disabled={locked}
                  onChange={() => toggle(i)}
                  aria-label={`Add ${p.name}`}
                />
                <Avatar name={p.name} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <b className="font-semibold">{p.name}</b>
                    {p.url ? (
                      <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-[12px] text-muted hover:text-accent" title="Their LinkedIn profile">
                        LinkedIn <ExternalLink size={11} strokeWidth={2} aria-hidden />
                      </a>
                    ) : (
                      <span className="text-[12px] text-faint">no LinkedIn link</span>
                    )}
                    {p.pqe_years != null ? <span className="text-[12px] text-muted">says {formatPqe(p.pqe_years)}</span> : null}
                  </div>
                  {p.headline ? <p className="truncate text-[13px] text-muted">{p.headline}</p> : null}
                  {p.comment ? <p className="mt-0.5 line-clamp-2 text-[13px] text-ink/80">&ldquo;{p.comment}&rdquo;</p> : null}
                  {p.emails.length || p.phones.length ? (
                    <p className="mt-1 flex flex-wrap gap-1.5">
                      {p.emails.map((e) => (
                        <span key={e} className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-[12px] ring-1 ring-line">
                          <Mail size={11} strokeWidth={2} aria-hidden /> {e}
                        </span>
                      ))}
                      {p.phones.map((ph) => (
                        <span key={ph} className="inline-flex items-center gap-1 rounded-full bg-surface px-2 py-0.5 text-[12px] ring-1 ring-line">
                          <Phone size={11} strokeWidth={2} aria-hidden /> {ph}
                        </span>
                      ))}
                    </p>
                  ) : null}
                  {!sure && maybes.length ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px]">
                      <span className="text-warn">Same name as someone in {BRAND_NAME}:</span>
                      <Select
                        value={who[i] ?? NEW}
                        onChange={(e) => setWho({ ...who, [i]: e.target.value })}
                        className="w-auto max-w-full text-[13px]"
                        aria-label={`Is ${p.name} someone already in ${BRAND_NAME}?`}
                      >
                        <option value={NEW}>Add as someone new</option>
                        {maybes.map((m) => (
                          <option key={m.candidate_id} value={m.candidate_id}>
                            It&apos;s {m.full_name}
                            {m.current_firm ? `, ${m.current_firm}` : ""}
                            {m.pqe_today != null ? `, ${formatPqe(m.pqe_today)}` : ""}
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : null}
                </div>
                <div className="flex max-w-[45%] shrink-0 flex-col items-end gap-1 text-right">
                  {sure ? (
                    <>
                      {sure.deletion_requested ? (
                        <Badge tone="danger">Asked us to delete their data</Badge>
                      ) : sure.on_mandate ? (
                        <Badge tone="ok">On this mandate</Badge>
                      ) : (
                        <Badge>In {BRAND_NAME}</Badge>
                      )}
                      <span className="text-[12px] text-muted">
                        <Link href={`/candidates/${sure.candidate_id}`} className="font-medium text-ink hover:text-accent">
                          {sure.full_name}
                        </Link>
                        {sure.owner_id && team[sure.owner_id] ? ` · owner ${team[sure.owner_id].split(" ")[0]}` : ""}
                        {sure.last_called_at ? ` · last call ${ago(sure.last_called_at)}` : " · no call yet"}
                      </span>
                    </>
                  ) : (
                    <Badge tone="accent">New</Badge>
                  )}
                  {sure?.blocked && mandate ? <Badge tone="warn">{mandate.client} would refuse their CV</Badge> : null}
                  {p.at_client && mandate ? <Badge tone="warn">Works at {mandate.client}</Badge> : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="sticky bottom-0 -mx-7 mt-4 border-t border-line bg-surface px-7 pb-1 pt-4">
        {err ? <p className="mb-3 rounded-2xl bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{err}</p> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={adding || !picked.size} onClick={onAdd}>
            {adding ? "Adding…" : picked.size ? `Add ${peopleCount(picked.size)} ${mandate ? "to Yet to speak" : `to ${BRAND_NAME}`}` : "Tick who to add"}
          </Button>
          <Button variant="ghost" disabled={adding} onClick={onAgain}>
            Paste another list
          </Button>
        </div>
        <p className="mt-2 text-[12px] text-muted">Nothing you pasted is kept. Only the people you add are saved, with their LinkedIn address and what they wrote.</p>
      </div>
    </div>
  );
}

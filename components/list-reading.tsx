"use client";

import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LoaderCircle, Mail, PenTool, Phone, TriangleAlert, X } from "lucide-react";
import { Button, TextButton } from "@/components/form";
import { AddButton, conflictWords, fitWords, ListReview, NEW, StandingBadge, type ListMandate } from "@/components/list-review";
import { useToast } from "@/components/toast";
import { Avatar, Badge } from "@/components/ui";
import { BRAND_NAME } from "@/lib/brand";
import { ago, formatPqe } from "@/lib/format";
import { guessKind, pastedEntries, peopleCount, standing, startsTicked, sureMatch, type Annotated, type ListEvent, type ListKind, type PastedEntry, type Standing } from "@/lib/linkedin-list";
import { begin, endEarly, onEvent, progress, resultIndex, type EntryTag, type Live, type LivePerson } from "@/lib/list-live";
import { addPeopleFromList, undoPeopleFromList, type ListPick } from "@/app/(app)/mandates/actions";

// Reading a LinkedIn list, on screen. What was pasted sits on the left; people land on the right the
// moment the AI has written them, and each is checked against the database as they land. Everything
// shown has happened: nothing is slowed down, padded or made up for the show (lib/list-live.ts).
// It lives in the app's providers, not on a page, so the reading carries on while someone works
// elsewhere: "Keep working" folds it into a button in the corner.

type Job = {
  id: number;
  entries: PastedEntry[];
  mandate: ListMandate | null;
  team: Record<string, string>;
  startedAt: number;
  endedAt: number | null;
  live: Live;
};
type Start = { a: Annotated; mandate: ListMandate | null; team: Record<string, string> };

const Ctx = createContext<{ start: (s: Start) => void; show: () => void; waiting: { label: string; reading: boolean } | null }>({ start: () => {}, show: () => {}, waiting: null });

/** Start reading a list; `waiting` is one already being read, or read and not added yet. */
export const useListReading = () => useContext(Ctx);

const DROPPED = "The connection dropped part-way, so this is who had been read by then. Paste the list again for the rest.";
const STOPPED = "Stopped early, so this is who had been read by then.";

export function ListReadingProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const [job, setJob] = useState<Job | null>(null);
  const [open, setOpenState] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [who, setWho] = useState<Record<number, string>>({});
  const onScreen = useRef(false);
  const run = useRef<{ id: number; stop: AbortController } | null>(null);

  const setOpen = useCallback((v: boolean) => {
    onScreen.current = v;
    setOpenState(v);
  }, []);
  const show = useCallback(() => setOpen(true), [setOpen]);

  const start = useCallback(
    async ({ a, mandate, team }: Start) => {
      run.current?.stop.abort();
      const id = (run.current?.id ?? 0) + 1;
      const stop = new AbortController();
      run.current = { id, stop };
      let live = begin(guessKind(a.text));
      const first: Job = { id, entries: pastedEntries(a), mandate, team, startedAt: Date.now(), endedAt: null, live };
      setPicked(new Set());
      setWho({});
      setJob(first);
      setOpen(true);

      const move = (next: Live) => {
        if (run.current?.id !== id || next === live) return;
        const ended = live.phase === "reading" && next.phase !== "reading";
        live = next;
        setJob((j) => (j?.id === id ? { ...j, live, endedAt: ended ? Date.now() : j.endedAt } : j));
        if (!ended) return;
        if (live.result) setPicked(new Set(live.result.people.flatMap((p, i) => (startsTicked(standing(p)) ? [i] : []))));
        if (!onScreen.current)
          toast({
            message: live.result ? `${peopleCount(live.result.people.length)} read from LinkedIn` : "The LinkedIn list couldn't be read",
            action: { label: "Open", onClick: show },
          });
      };

      try {
        const res = await fetch("/api/linkedin/list", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: a.text, refs: a.refs, cut: a.cut, mandateId: mandate?.id ?? null }),
          signal: stop.signal,
        });
        if (res.redirected) throw new Error("You're signed out. Sign in again, then paste the list again.");
        if (!res.ok || !res.body) {
          const j = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(j?.error ?? `Couldn't read the list (error ${res.status}).`);
        }
        const reader = res.body.getReader();
        const text = new TextDecoder();
        let rest = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          rest += text.decode(value, { stream: true });
          const lines = rest.split("\n");
          rest = lines.pop() ?? "";
          move(lines.filter(Boolean).reduce((s, l) => onEvent(s, JSON.parse(l) as ListEvent), live));
        }
        move(endEarly(live, DROPPED));
      } catch (e) {
        if (stop.signal.aborted) move(endEarly(live, STOPPED));
        else move(endEarly(live, live.people.length ? DROPPED : e instanceof Error && !(e instanceof TypeError) ? e.message : "Couldn't reach the server. Check the internet and try again."));
      }
    },
    [setOpen, show, toast],
  );

  const drop = useCallback(() => {
    run.current?.stop.abort();
    if (run.current) run.current = { ...run.current, id: run.current.id + 1 };
    setOpen(false);
    setJob(null);
  }, [setOpen]);

  const value = useMemo(
    () => ({
      start: (s: Start) => void start(s),
      show,
      waiting: job && job.live.phase !== "failed" ? { label: job.mandate?.label ?? BRAND_NAME, reading: job.live.phase === "reading" } : null,
    }),
    [start, show, job],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {job ? (
        <>
          <Stage
            key={job.id}
            job={job}
            open={open}
            onFold={() => setOpen(false)}
            onStop={() => run.current?.stop.abort()}
            onDrop={drop}
            picked={picked}
            setPicked={setPicked}
            who={who}
            setWho={setWho}
          />
          {open ? null : <Corner job={job} onOpen={show} onDrop={drop} />}
        </>
      ) : null}
    </Ctx.Provider>
  );
}

// ---------- In the corner, while someone works elsewhere ----------

function Corner({ job, onOpen, onDrop }: { job: Job; onOpen: () => void; onDrop: () => void }) {
  const reading = job.live.phase === "reading";
  const n = job.live.people.length;
  return (
    <div className="forest-side rise no-print fixed bottom-24 right-8 z-40 flex items-center gap-1 rounded-3xl bg-hero p-1.5 text-[13px] text-ink shadow-[0_18px_40px_-16px_rgb(29_42_36/0.6)]">
      <button type="button" onClick={onOpen} className="state flex items-center gap-2.5 rounded-2xl px-3 py-2 text-left font-medium">
        <PenTool size={16} strokeWidth={1.8} className={`text-sage ${reading ? "nib-writing" : ""}`} aria-hidden />
        <span className="tabular-nums">
          {reading ? (n ? `${peopleCount(n)} so far` : "Reading the list") : job.live.phase === "failed" ? "The list couldn't be read" : `${peopleCount(n)} from LinkedIn to add`}
        </span>
      </button>
      {reading ? null : (
        <button type="button" onClick={onDrop} className="state grid h-8 w-8 place-items-center rounded-full text-muted" aria-label="Put this list away" title="Put this list away">
          <X size={15} strokeWidth={2} />
        </button>
      )}
    </div>
  );
}

// ---------- The stage ----------

type Group = "all" | "new" | "known" | "conflict" | "client" | "on" | "maybe";
const inGroup = (g: Group, s: Standing | null) => g === "all" || s === g || (g === "known" && s === "gone");

const things = (kind: ListKind, n: number) => (kind === "post_comments" ? (n === 1 ? "comment" : "comments") : kind === "search_results" ? (n === 1 ? "result" : "results") : n === 1 ? "entry" : "entries");
const seconds = (ms: number) => Math.max(1, Math.round(ms / 1000));
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
/** Copying one person across by hand (name, link, headline, a search for duplicates): half a minute, at the quickest. */
const BY_HAND_SECONDS = 30;

function Stage({
  job,
  open,
  onFold,
  onStop,
  onDrop,
  picked,
  setPicked,
  who,
  setWho,
}: {
  job: Job;
  open: boolean;
  onFold: () => void;
  onStop: () => void;
  onDrop: () => void;
  picked: Set<number>;
  setPicked: (s: Set<number>) => void;
  who: Record<number, string>;
  setWho: (w: Record<number, string>) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const toast = useToast();
  const { live, mandate, team, entries } = job;
  const reading = live.phase === "reading";
  const result = live.result;
  const [group, setGroup] = useState<Group>("all");
  const [ticking, setTicking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Without the AI there's nothing to watch: straight to the list.
  const review = !!result && (ticking || live.how === "links");

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const at = useMemo(() => progress(entries, live), [entries, live]);
  // The post itself, when it was copied along with its comments, isn't one of them.
  const total = entries.length - (live.kind === "post_comments" && entries[0]?.author && entries.length > 1 ? 1 : 0);
  const standings = useMemo(() => new Map(live.people.map((p) => [p.n, p.checked ? standing(p) : null])), [live.people]);
  const counts = useMemo(() => {
    const c: Record<Group, number> = { all: live.people.length, new: 0, known: 0, conflict: 0, client: 0, on: 0, maybe: 0 };
    for (const s of standings.values()) if (s) c[s === "gone" ? "known" : s]++;
    return c;
  }, [live.people.length, standings]);
  const newestFirst = useMemo(() => [...live.people].reverse().filter((p) => inGroup(group, standings.get(p.n) ?? null)), [live.people, group, standings]);

  async function add() {
    if (!result || !picked.size) return;
    setAdding(true);
    setErr(null);
    const picks: ListPick[] = [...picked]
      .sort((x, y) => x - y)
      .map((i) => {
        const p = result.people[i];
        const said = who[i];
        return {
          candidate_id: sureMatch(p)?.candidate_id ?? (said && said !== NEW ? said : null),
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
          practice_areas: p.practice_areas,
        };
      });
    const r = await addPeopleFromList(mandate?.id ?? null, result.kind, picks).catch(() => ({ error: "Couldn't reach the server. Check the internet and try again." }) as Awaited<ReturnType<typeof addPeopleFromList>>);
    setAdding(false);
    if (r.error) return setErr(r.error);
    const made = r.created?.length ?? 0;
    toast({
      message: `${peopleCount(r.count ?? picks.length)} added${mandate ? " to Yet to speak" : ` to ${BRAND_NAME}`}${made && mandate ? `, ${made} new to ${BRAND_NAME}` : ""}`,
      action: {
        label: "Undo",
        onClick: async () => {
          const u = await undoPeopleFromList(r.entries ?? [], r.created ?? []);
          toast({ message: u.error ?? (u.removed ? "Undone" : "Too late to undo. Drop them from the mandate instead.") });
        },
      },
    });
    onDrop();
  }

  const byComments = live.kind === "post_comments";
  const title = reading
    ? byComments
      ? "Reading the comments"
      : live.kind === "search_results"
        ? "Reading the search results"
        : "Reading the list"
    : result
      ? live.early
        ? `${peopleCount(live.people.length)}, stopped early`
        : `${peopleCount(live.people.length)} from ${total} ${things(live.kind, total)}`
      : "Couldn't read this list";
  const took = job.endedAt ? seconds(job.endedAt - job.startedAt) : null;
  const byHand = Math.round((live.people.length * BY_HAND_SECONDS) / 60);
  const subtitle = reading
    ? `Each person is checked against ${BRAND_NAME}${mandate ? `, and for conflicts with ${mandate.client},` : ""} as they land.`
    : result && !live.early && live.how === "ai" && took
      ? `Read and checked in ${took} second${took === 1 ? "" : "s"}.${byHand >= 5 ? ` Copying them across by hand takes about ${byHand} minutes.` : ""}`
      : null;

  const chips: { g: Group; n: number; label: string; dot: string; loud?: boolean; hide?: boolean }[] = [
    { g: "all", n: counts.all, label: counts.all === 1 ? "person" : "people", dot: "bg-sage" },
    { g: "new", n: counts.new, label: "new", dot: "bg-ok" },
    { g: "known", n: counts.known, label: `already in ${BRAND_NAME}`, dot: "bg-mist-ink" },
    { g: "on", n: counts.on, label: "on this mandate", dot: "bg-accent", hide: !counts.on },
    { g: "conflict", n: counts.conflict, label: counts.conflict === 1 ? "conflict" : "conflicts", dot: "bg-danger", loud: true, hide: !mandate },
    { g: "client", n: counts.client, label: `at ${mandate?.client ?? "the client"} now`, dot: "bg-clay-ink", hide: !mandate },
    { g: "maybe", n: counts.maybe, label: counts.maybe === 1 ? "shares a name" : "share a name", dot: "bg-sand-ink", hide: !counts.maybe },
  ];

  return (
    <dialog ref={ref} onClose={onFold} aria-label="People from LinkedIn" className="stage m-0 h-dvh max-h-none w-screen max-w-none bg-canvas p-0 text-ink">
      {open ? (
        <div className="flex h-full flex-col gap-4 p-5">
          <section className="forest-side shrink-0 rounded-3xl bg-hero px-7 py-5 text-ink">
            <div className="flex items-center justify-between gap-4 text-[13px]">
              <p className="flex min-w-0 items-center gap-2.5 text-muted">
                <span className="shrink-0 rounded-full bg-ink/10 px-2.5 py-1 font-medium text-ink">From LinkedIn</span>
                <span className="truncate">{mandate ? mandate.label : `Into ${BRAND_NAME}, no mandate`}</span>
              </p>
              <div className="flex shrink-0 items-center gap-3">
                <Clock from={job.startedAt} to={job.endedAt} />
                {reading ? (
                  <>
                    <TextButton className="text-[13px]" onClick={onStop}>
                      Stop
                    </TextButton>
                    <button type="button" data-variant="secondary" onClick={onFold} className="state btn-fill inline-flex h-9 items-center overflow-hidden rounded-full bg-ink/10 px-4 font-medium text-ink">
                      Keep working
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={onFold} className="state grid h-9 w-9 place-items-center rounded-full text-muted" aria-label="Close for now" title="Close for now">
                    <X size={18} strokeWidth={1.8} />
                  </button>
                )}
              </div>
            </div>
            <div className="mt-2 flex items-end gap-4">
              {live.how === "links" ? null : <PenTool size={32} strokeWidth={1.6} aria-hidden className={`mb-3 shrink-0 text-sage ${reading ? "nib-writing" : ""}`} />}
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-[44px] leading-[1.1] tracking-[-0.01em]" aria-live="polite">
                  {title}
                </h2>
                <Ink share={reading || live.early ? (entries.length ? at.read / entries.length : 0) : result ? 1 : 0} />
              </div>
            </div>
            {subtitle ? <p className="mt-2 text-[14px] text-muted [@media(max-height:760px)]:hidden">{subtitle}</p> : null}
            {live.phase === "failed" || (live.how === "links" && reading) ? null : (
              <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Show only">
                {chips
                  .filter((c) => !c.hide)
                  .map((c) => (
                    <button
                      key={c.g}
                      type="button"
                      aria-pressed={group === c.g}
                      onClick={() => setGroup(group === c.g ? "all" : c.g)}
                      className={`state flex items-baseline gap-2 rounded-2xl px-3.5 py-2 ${group === c.g && c.g !== "all" ? "bg-ink/20 ring-1 ring-sage" : "bg-ink/8"}`}
                    >
                      <span className={`h-2 w-2 self-center rounded-full ${c.dot}`} aria-hidden />
                      <b key={c.loud ? c.n : undefined} className={`text-[20px] font-semibold leading-none tabular-nums ${c.loud && c.n ? "live-ping rounded-full text-danger" : ""}`}>
                        {c.n}
                      </b>
                      <span className="text-[13px] text-muted">{c.label}</span>
                    </button>
                  ))}
              </div>
            )}
          </section>

          {live.phase === "failed" ? (
            <section className="grid min-h-0 flex-1 place-items-center rounded-3xl bg-surface p-8">
              <div className="max-w-md text-center">
                <p className="text-[16px] font-medium">{live.error}</p>
                <Button className="mt-5" variant="primary" onClick={onDrop}>
                  Close
                </Button>
              </div>
            </section>
          ) : review && result ? (
            <section className="min-h-0 flex-1 overflow-y-auto rounded-3xl bg-surface p-6">
              <div className="mx-auto max-w-4xl">
                <ListReview result={result} mandate={mandate} team={team} show={(p) => inGroup(group, standing(p))} picked={picked} setPicked={setPicked} who={who} setWho={setWho} />
              </div>
            </section>
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-4">
              <Pasted entries={entries} tags={at.tags} current={at.current} read={at.read} kind={live.kind} over={!reading && !live.early} />
              <section className="flex min-h-0 flex-col rounded-3xl bg-surface pt-4">
                <h3 className="px-6 pb-2 text-[16px] font-semibold">People found</h3>
                <ul className="min-h-0 flex-1 overflow-y-auto px-3 pb-3" aria-label="People found, the latest first">
                  {newestFirst.map((p) => (
                    <Landed key={p.n} p={p} s={standings.get(p.n) ?? null} mandate={mandate} team={team} />
                  ))}
                  {!live.people.length ? <li className="px-3 py-2 text-[13px] text-muted">People appear here as they&apos;re read.</li> : null}
                </ul>
              </section>
            </div>
          )}

          {live.phase === "failed" ? null : (
            <section className="shrink-0 rounded-3xl bg-surface px-6 py-3.5">
              {err || result?.note ? <p className={`mb-3 rounded-2xl px-4 py-2.5 text-[13px] ${err ? "bg-danger-soft text-danger" : "bg-warn-soft text-warn"}`}>{err ?? result?.note}</p> : null}
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
                {result ? (
                  <>
                    <Summary job={job} picked={picked} />
                    <div className="flex items-center gap-2">
                      <TextButton className="mr-2 text-[13px]" disabled={adding} onClick={onDrop}>
                        Discard
                      </TextButton>
                      {live.how === "links" ? null : (
                        <Button disabled={adding} onClick={() => setTicking(!ticking)}>
                          {ticking ? "Back to the reading" : `Check all ${live.people.length}`}
                        </Button>
                      )}
                      <AddButton count={picked.size} mandate={mandate} adding={adding} onAdd={() => void add()} />
                    </div>
                  </>
                ) : (
                  <p className="text-[13px] text-muted">
                    {BRAND_NAME} reads only what was pasted, and keeps only the people you add. You can keep working: it says when the list is ready.
                  </p>
                )}
              </div>
            </section>
          )}
        </div>
      ) : null}
    </dialog>
  );
}

/** Who goes on, who stays off, in one line. */
function Summary({ job, picked }: { job: Job; picked: Set<number> }) {
  const { live, mandate } = job;
  const index = resultIndex(live);
  const ticked = live.people.filter((p) => picked.has(index.get(p.n) ?? -1));
  const fresh = ticked.filter((p) => !sureMatch(p)).length;
  const known = ticked.length - fresh;
  const left = (s: Standing) => live.people.filter((p) => standing(p) === s && !picked.has(index.get(p.n) ?? -1)).length;
  const [conflict, atClient, maybe] = [left("conflict"), left("client"), left("maybe")];
  const off = [
    conflict && mandate ? `${conflict} ${mandate.client} would refuse` : null,
    atClient && mandate ? `${atClient} who work${atClient === 1 ? "s" : ""} at ${mandate.client}` : null,
    maybe ? `${maybe} who share${maybe === 1 ? "s" : ""} a name with someone here` : null,
  ].filter(Boolean);
  return (
    <p className="min-w-0 flex-1 text-[14px]">
      <b className="font-semibold">{ticked.length ? `${peopleCount(ticked.length)} ticked` : "Nobody ticked"}</b>
      {ticked.length ? <span className="text-muted">{`: ${[fresh ? `${fresh} new` : null, known ? `${known} already in ${BRAND_NAME}` : null].filter(Boolean).join(", ")}.`}</span> : null}
      {off.length ? <span className="text-muted">{` Left for you to decide: ${off.join(", ")}.`}</span> : null}
    </p>
  );
}

function Clock({ from, to }: { from: number; to: number | null }) {
  const [now, setNow] = useState(from);
  useEffect(() => {
    if (to) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [to]);
  return (
    <span className="tabular-nums text-muted" aria-hidden>
      {clock(to ? seconds(to - from) : Math.floor(Math.max(0, now - from) / 1000))}
    </span>
  );
}

/** The line the nib draws under the title: how much of the paste has been read. */
function Ink({ share }: { share: number }) {
  return (
    <svg viewBox="0 0 600 12" aria-hidden className="mt-1 block h-auto w-full max-w-[34rem]">
      <path
        d="M3 8 C 90 3, 170 11, 260 6 S 430 2, 520 7 S 590 6, 597 5"
        pathLength={100}
        fill="none"
        stroke="var(--color-sage)"
        strokeWidth={3}
        strokeLinecap="round"
        strokeDasharray="100 200"
        strokeDashoffset={100 - Math.round(share * 100)}
        opacity={share > 0 ? 1 : 0}
        style={{ transition: "stroke-dashoffset 0.5s var(--ease-quick), opacity 0.2s" }}
      />
    </svg>
  );
}

const TAG: Record<Exclude<EntryTag, null>, string> = { pulled: "Found", same: "Same person", author: "The post's author", skipped: "Skipped" };

/** What was pasted, with the reading moving down it. Follows along until someone scrolls it themselves. */
function Pasted({ entries, tags, current, read, kind, over }: { entries: PastedEntry[]; tags: EntryTag[]; current: number; read: number; kind: ListKind; over: boolean }) {
  const box = useRef<HTMLUListElement>(null);
  const mine = useRef(false);
  useEffect(() => {
    const ul = box.current;
    const li = current >= 0 ? (ul?.children[current] as HTMLElement | undefined) : undefined;
    if (!ul || !li || mine.current) return;
    const to = Math.max(0, li.offsetTop - ul.clientHeight * 0.3);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      ul.scrollTop = to;
      return;
    }
    // Eases towards the line being read, and simply keeps going when that line moves on.
    let frame = 0;
    let left = 90;
    const step = () => {
      const gap = to - ul.scrollTop;
      if (Math.abs(gap) < 1 || left-- <= 0) return;
      ul.scrollTop += Math.abs(gap) < 8 ? Math.sign(gap) : gap * 0.14;
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [current]);
  return (
    <section className="flex min-h-0 flex-col rounded-3xl bg-surface pt-4">
      <div className="flex items-baseline justify-between gap-3 px-6 pb-2">
        <h3 className="text-[16px] font-semibold">What you pasted</h3>
        <span className="text-[13px] tabular-nums text-muted">{over ? "All read" : `${read} of ${entries.length} ${things(kind, entries.length)}`}</span>
      </div>
      <ul
        ref={box}
        onWheel={() => {
          mine.current = true;
        }}
        onPointerDown={() => {
          mine.current = true;
        }}
        className="relative min-h-0 flex-1 overflow-y-auto px-3 pb-3"
      >
        {entries.map((e, i) => (
          <Entry key={i} e={e} tag={tags[i]} now={i === current} />
        ))}
      </ul>
    </section>
  );
}

const Entry = memo(function Entry({ e, tag, now }: { e: PastedEntry; tag: EntryTag; now: boolean }) {
  const quiet = tag && tag !== "pulled";
  return (
    <li className={`rounded-2xl px-3 py-2 text-[13px] ${now ? "live-read" : ""}`}>
      <div className="flex items-baseline justify-between gap-3">
        <p className={`min-w-0 truncate ${quiet ? "text-muted" : ""}`}>
          {e.name ? <b className="font-semibold">{e.name}</b> : null}
          {e.headline ? <span className="text-muted">{` · ${e.headline}`}</span> : null}
          {!e.name ? e.text : null}
        </p>
        {tag ? <span className={`shrink-0 text-[12px] font-medium ${tag === "pulled" ? "text-draft-ink" : "text-muted"}`}>{TAG[tag]}</span> : null}
      </div>
      {e.name && e.text ? <p className={`mt-0.5 truncate ${quiet ? "text-muted" : "text-ink/80"}`}>{e.text}</p> : null}
    </li>
  );
});

/** Someone just read out of the list; the check fills in a moment later. */
const Landed = memo(function Landed({ p, s, mandate, team }: { p: LivePerson; s: Standing | null; mandate: ListMandate | null; team: Record<string, string> }) {
  const x = p.person;
  const sure = sureMatch(p);
  const fit = fitWords(p.fits, mandate);
  const line = [x.designation, x.firm, x.pqe_years != null ? formatPqe(x.pqe_years) : null, ...x.practice_areas, x.city].filter(Boolean).join(" · ") || x.headline;
  const owner = sure?.owner_id ? team[sure.owner_id]?.split(" ")[0] : null;
  const detail =
    s === "conflict" && mandate
      ? conflictWords(mandate.client, sure?.blocked_why)
      : s === "known" && sure
        ? `${owner ? `${owner}'s candidate, ` : ""}${sure.last_called_at ? `last call ${ago(sure.last_called_at)}` : "no call yet"}`
        : s === "maybe"
          ? `Same name as ${p.matches[0].full_name}${p.matches[0].current_firm ? `, ${p.matches[0].current_firm}` : ""}, with no LinkedIn on file`
          : null;
  return (
    <li className="live-land">
      <div>
        <div className={`mb-2 flex items-center gap-3 rounded-2xl px-3.5 py-2.5 ring-1 ring-inset transition-colors duration-300 ${s === "conflict" ? "live-shake bg-danger-soft/45 ring-danger" : "bg-surface ring-line"}`}>
          <Avatar name={x.name} size={36} />
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2">
              <b className="truncate font-semibold">{x.name}</b>
              {x.phones.length ? <Phone size={12} strokeWidth={2} className="shrink-0 text-muted" aria-label="Left a phone number" /> : null}
              {x.emails.length ? <Mail size={12} strokeWidth={2} className="shrink-0 text-muted" aria-label="Left an email" /> : null}
            </p>
            {line ? <p className="truncate text-[13px] text-muted">{line}</p> : null}
            {detail ? <p className={`mt-0.5 text-[13px] font-medium ${s === "conflict" ? "text-danger" : s === "maybe" ? "text-warn" : "text-ink/80"}`}>{detail}</p> : null}
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1.5">
            {s ? (
              <span key={s} className="pop inline-flex items-center gap-1">
                {s === "conflict" ? <TriangleAlert size={14} strokeWidth={2} className="text-danger" aria-hidden /> : null}
                <StandingBadge s={s} client={mandate?.client} />
              </span>
            ) : (
              <Badge>
                <LoaderCircle size={12} strokeWidth={2.2} className="animate-spin" aria-hidden />
                Checking
              </Badge>
            )}
            {fit ? (
              <span className="pop" title={fit.title}>
                <Badge tone={fit.sure ? "accent" : "neutral"}>{fit.text}</Badge>
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </li>
  );
});

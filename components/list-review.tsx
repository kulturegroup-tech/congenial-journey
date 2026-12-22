"use client";

import { ExternalLink, Mail, Phone } from "lucide-react";
import Link from "@/components/fast-link";
import { AiTag, Button, Select, TextButton } from "@/components/form";
import { Avatar, Badge } from "@/components/ui";
import { BRAND_NAME } from "@/lib/brand";
import { ago, formatPqe } from "@/lib/format";
import { peopleCount, standing, sureMatch, type ListEntry, type ListFit, type ListResult, type Standing } from "@/lib/linkedin-list";

export type ListMandate = { id: string; label: string; client: string };
export const NEW = "new";

/** "Fits this mandate", "Fits 2 open mandates"; "May fit" when practice fits but nobody said their PQE. */
export function fitWords(fits: ListFit[], mandate: ListMandate | null): { text: string; title: string; sure: boolean } | null {
  if (!fits.length) return null;
  const sure = fits.filter((f) => f.sure);
  const here = mandate ? fits.find((f) => f.mandate_id === mandate.id) : undefined;
  const open = (n: number) => `${n} open mandate${n === 1 ? "" : "s"}`;
  const title = fits.map((f) => (f.sure ? f.label : `${f.label} (PQE not stated)`)).join("\n");
  if (here?.sure) return { text: sure.length > 1 ? `Fits this and ${sure.length - 1} more` : "Fits this mandate", title, sure: true };
  if (sure.length) return { text: `Fits ${open(sure.length)}`, title, sure: true };
  return { text: here ? "May fit this mandate" : `May fit ${open(fits.length)}`, title, sure: false };
}

/** What the check found, in a word or two. */
export function StandingBadge({ s, client }: { s: Standing; client?: string }) {
  if (s === "new") return <Badge tone="ok">New</Badge>;
  if (s === "known") return <Badge>In {BRAND_NAME}</Badge>;
  if (s === "conflict") return <Badge tone="danger">Conflict</Badge>;
  if (s === "client") return <Badge tone="warn">Works at {client ?? "the client"}</Badge>;
  if (s === "on") return <Badge tone="accent">On this mandate</Badge>;
  if (s === "maybe") return <Badge tone="warn">Same name here</Badge>;
  return <Badge tone="danger">Asked us to delete their data</Badge>;
}

/** Everyone read from the list, with a tick each: who goes on the mandate, or into Covaro. */
export function ListReview({
  result,
  mandate,
  team,
  show,
  picked,
  setPicked,
  who,
  setWho,
}: {
  result: ListResult;
  mandate: ListMandate | null;
  team: Record<string, string>;
  /** Only these people (a count was clicked), or everyone. */
  show: (p: ListEntry) => boolean;
  picked: Set<number>;
  setPicked: (s: Set<number>) => void;
  who: Record<number, string>;
  setWho: (w: Record<number, string>) => void;
}) {
  const people = result.people;
  const locked = (p: ListEntry) => ["on", "gone"].includes(standing(p));
  const shown = people.map((p, i) => ({ p, i })).filter(({ p }) => show(p));
  /** Someone who shares a name with a person on file: nobody has said yet whether it's them. */
  const unsaid = (p: ListEntry, i: number) => standing(p) === "maybe" && !who[i];
  const put = (is: number[], on: boolean) => {
    const next = new Set(picked);
    for (const i of is) if (on) next.add(i);
    else next.delete(i);
    setPicked(next);
  };

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
        {result.how === "ai" ? <AiTag /> : null}
        <span className="text-muted">{shown.length === people.length ? "Tick who to add" : `Showing ${peopleCount(shown.length)} of ${people.length}`}</span>
        <span className="ml-auto flex gap-3">
          <TextButton onClick={() => put(shown.filter(({ p, i }) => !locked(p) && !unsaid(p, i)).map(({ i }) => i), true)}>Tick all</TextButton>
          <TextButton onClick={() => put(shown.map(({ i }) => i), false)}>Untick all</TextButton>
        </span>
      </div>
      <ul className="space-y-1.5">
        {shown.map(({ p, i }) => {
          const s = standing(p);
          const sure = sureMatch(p);
          const maybes = sure ? [] : p.matches;
          const on = picked.has(i);
          const fit = fitWords(p.fits, mandate);
          return (
            <li key={`${p.slug ?? p.name}-${i}`}>
              <div className={`state state-ink flex items-start gap-3 overflow-hidden rounded-2xl px-3 py-2.5 transition-colors ${on ? "bg-accent-soft/70" : "bg-canvas"} ${locked(p) ? "opacity-60" : ""}`}>
                <input
                  type="checkbox"
                  className="mt-2.5 accent-[var(--color-accent)]"
                  checked={on}
                  disabled={locked(p)}
                  onChange={() => {
                    if (!on && unsaid(p, i)) setWho({ ...who, [i]: NEW });
                    put([i], !on);
                  }}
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
                    {p.practice_areas.length ? <span className="text-[12px] text-muted">{p.practice_areas.join(", ")}</span> : null}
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
                  {s === "conflict" && mandate ? <p className="mt-1 text-[13px] text-danger">{conflictWords(mandate.client, sure?.blocked_why)}</p> : null}
                  {maybes.length ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[12px]">
                      <span className="text-warn">Same name as someone in {BRAND_NAME}:</span>
                      <Select
                        value={who[i] ?? ""}
                        onChange={(e) => {
                          setWho({ ...who, [i]: e.target.value });
                          put([i], !!e.target.value);
                        }}
                        className="w-auto max-w-full text-[13px]"
                        aria-label={`Is ${p.name} someone already in ${BRAND_NAME}?`}
                      >
                        <option value="">Is it them?</option>
                        <option value={NEW}>No, add as someone new</option>
                        {maybes.map((m) => (
                          <option key={m.candidate_id} value={m.candidate_id}>
                            Yes, it&apos;s {m.full_name}
                            {m.current_firm ? `, ${m.current_firm}` : ""}
                            {m.pqe_today != null ? `, ${formatPqe(m.pqe_today)}` : ""}
                          </option>
                        ))}
                      </Select>
                    </div>
                  ) : null}
                </div>
                <div className="flex max-w-[45%] shrink-0 flex-col items-end gap-1 text-right">
                  <StandingBadge s={s} client={mandate?.client} />
                  {fit ? (
                    <span title={fit.title}>
                      <Badge tone={fit.sure ? "accent" : "neutral"}>{fit.text}</Badge>
                    </span>
                  ) : null}
                  {sure ? (
                    <span className="text-[12px] text-muted">
                      <Link href={`/candidates/${sure.candidate_id}`} target="_blank" className="font-medium text-ink hover:text-accent">
                        {sure.full_name}
                      </Link>
                      {sure.owner_id && team[sure.owner_id] ? ` · owner ${team[sure.owner_id].split(" ")[0]}` : ""}
                      {sure.last_called_at ? ` · last call ${ago(sure.last_called_at)}` : " · no call yet"}
                    </span>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** "JSA already has their CV: applied via job portal on 12 Sep 2026." */
export function conflictWords(client: string, why: string | null | undefined): string {
  return why ? `${client} already has their CV: ${why[0].toLowerCase()}${why.slice(1)}.` : `${client} already has their CV and would refuse it from us.`;
}

export function AddButton({ count, mandate, adding, onAdd }: { count: number; mandate: ListMandate | null; adding: boolean; onAdd: () => void }) {
  return (
    <Button variant="primary" disabled={adding || !count} onClick={onAdd}>
      {adding ? "Adding…" : count ? `Add ${peopleCount(count)} ${mandate ? "to Yet to speak" : `to ${BRAND_NAME}`}` : "Tick who to add"}
    </Button>
  );
}

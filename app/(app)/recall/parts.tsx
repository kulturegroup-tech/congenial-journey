"use client";

import { useState, useTransition } from "react";
import Link from "@/components/fast-link";
import { Button } from "@/components/form";
import { PersonRow } from "@/components/context-menu";
import { useToast } from "@/components/toast";
import { Avatar, Badge } from "@/components/ui";
import { fitLevel } from "@/lib/intake";
import { addCandidates, setNotAFit, undoAdds } from "../mandates/actions";
import { undoMessage } from "../mandates/[id]/panels";
import { RowActions } from "../today/parts";

export type RecallFit = { mandate_id: string; label: string; score: number; reasons: string[]; mine: boolean };
export type RecallPersonData = { id: string; name: string; line: string; phone: string | null; last: string; fits: RecallFit[] };

/** One person Recall found, with every open mandate they fit: add them to it, or say they're not a fit. */
export function RecallPerson({ p }: { p: RecallPersonData }) {
  const [gone, setGone] = useState<string[]>([]);
  const [pending, start] = useTransition();
  const toast = useToast();
  const fits = p.fits.filter((f) => !gone.includes(f.mandate_id));
  if (!fits.length) return null;
  const hide = (id: string) => setGone((g) => [...g, id]);
  const show = (id: string) => setGone((g) => g.filter((x) => x !== id));

  const add = (f: RecallFit) =>
    start(async () => {
      const r = await addCandidates(f.mandate_id, [p.id]);
      if (r.error) return toast({ message: r.error });
      hide(f.mandate_id);
      toast({
        message: `${p.name} added to ${f.label}, at Yet to speak`,
        action: r.added?.length
          ? {
              label: "Undo",
              onClick: () =>
                start(async () => {
                  const u = await undoAdds(r.added!);
                  toast({ message: undoMessage(u) });
                  if (!u.error && u.removed) show(f.mandate_id);
                }),
            }
          : undefined,
      });
    });

  const notAFit = (f: RecallFit) =>
    start(async () => {
      const r = await setNotAFit(f.mandate_id, p.id);
      if (r.error) return toast({ message: r.error });
      hide(f.mandate_id);
      toast({
        message: `${p.name} won't be suggested for ${f.label} again`,
        action: {
          label: "Undo",
          onClick: () =>
            start(async () => {
              const u = await setNotAFit(f.mandate_id, p.id, false);
              toast({ message: u.error ?? "Undone" });
              if (!u.error) show(f.mandate_id);
            }),
        },
      });
    });

  return (
    <PersonRow as="li" person={{ id: p.id, name: p.name, phone: p.phone }} className="rounded-3xl bg-surface p-4 ring-1 ring-line shadow-card dark:shadow-none">
      <div className="flex items-start gap-3.5">
        <Avatar name={p.name} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Link href={`/candidates/${p.id}`} className="text-[16px] font-semibold hover:text-accent">
              {p.name}
            </Link>
            <RowActions phone={p.phone} candidateId={p.id} />
          </div>
          <p className="text-[13px] text-muted">{p.line}</p>
          <p className="text-[12px] text-faint">{p.last}</p>
          <ul className="mt-3 space-y-1.5">
            {fits.map((f) => {
              const level = fitLevel(f.score);
              return (
                <li key={f.mandate_id} className="flex items-center gap-3 rounded-2xl bg-canvas px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/mandates/${f.mandate_id}`} className="font-medium hover:text-accent">
                        {f.label}
                      </Link>
                      <Badge tone={level === "Strong" ? "accent" : level === "Good" ? "ok" : "neutral"}>{level}</Badge>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {f.reasons.map((r) => (
                        <span key={r} className={`rounded-full px-2 py-0.5 text-[12px] ${r.startsWith("Asked for") ? "bg-accent-soft text-accent" : "bg-surface text-ink/70 ring-1 ring-line"}`}>
                          {r}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <Button size="sm" variant="secondary" disabled={pending} onClick={() => add(f)}>
                      Add to mandate
                    </Button>
                    <Button size="sm" variant="ghost" disabled={pending} onClick={() => notAFit(f)}>
                      Not a fit
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </PersonRow>
  );
}

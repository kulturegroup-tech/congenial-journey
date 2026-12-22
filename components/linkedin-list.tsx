"use client";

import { useState, type ReactNode } from "react";
import { ListChecks } from "lucide-react";
import { Button, Dialog, Select, TextButton } from "@/components/form";
import { useListReading } from "@/components/list-reading";
import type { ListMandate } from "@/components/list-review";
import { BRAND_NAME } from "@/lib/brand";
import { annotate } from "@/lib/linkedin-list";

// LinkedIn lists: someone copies the comments under a job post (or a page of people search results) on
// LinkedIn and pastes them here. The page keeps the links that came with the copy, and the reading
// takes over the screen (components/list-reading.tsx). Covaro never opens LinkedIn, and nothing
// pasted is kept.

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
  mandate?: ListMandate | null;
  mandates?: ListMandate[];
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
  mandate?: ListMandate | null;
  /** In Intake: pick a mandate first, or none. */
  mandates?: ListMandate[];
  team: Record<string, string>;
  trigger: (open: () => void) => ReactNode;
}) {
  const { start, show, waiting } = useListReading();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<string>(mandate?.id ?? "");
  const [err, setErr] = useState<string | null>(null);
  const chosen = mandate ?? mandates?.find((m) => m.id === target) ?? null;

  function take(html: string, plain: string) {
    const a = annotate(html || null, plain);
    if (a.text.length < 20) return setErr("That's too little to read. Copy the comments themselves and paste again.");
    setErr(null);
    setOpen(false);
    start({ a, mandate: chosen, team });
  }

  return (
    <Dialog wide title="People from LinkedIn" open={open} onOpenChange={setOpen} trigger={(o) => trigger(() => (setErr(null), o()))}>
      {(close) => (
        <div className="space-y-4">
          {waiting ? (
            <p className="flex flex-wrap items-baseline gap-x-2 rounded-2xl bg-warn-soft px-4 py-2.5 text-[13px] text-warn">
              <span>
                {waiting.reading ? `A list for ${waiting.label} is still being read.` : `The people read for ${waiting.label} haven't been added yet.`} Pasting a new list replaces it.
              </span>
              <TextButton
                className="text-[13px]"
                onClick={() => {
                  close();
                  show();
                }}
              >
                Open it
              </TextButton>
            </p>
          ) : null}
          {mandates && !mandate ? (
            <label className="block">
              <span className="mb-1.5 block text-[13px] font-medium text-ink/80">Add them to</span>
              <Select value={target} onChange={(e) => setTarget(e.target.value)}>
                <option value="">No mandate: just add them to {BRAND_NAME}</option>
                {mandates.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </label>
          ) : null}
          <div className="relative rounded-3xl border-[1.5px] border-dashed border-accent/25 bg-accent-soft/60 p-6 transition-colors focus-within:border-accent">
            <textarea
              aria-label="Paste the LinkedIn comments or search results here"
              value=""
              onChange={() => undefined}
              onPaste={(e) => {
                e.preventDefault();
                take(e.clipboardData.getData("text/html"), e.clipboardData.getData("text/plain"));
              }}
              className="absolute inset-0 h-full w-full cursor-text resize-none rounded-3xl bg-transparent p-6 text-transparent caret-accent outline-none"
            />
            <div className="pointer-events-none flex min-h-[11rem] flex-col justify-center gap-2">
              <p className="flex items-center gap-2 text-[16px] font-semibold">
                <ListChecks size={18} strokeWidth={1.75} className="text-accent" />
                Click here and paste (Ctrl or Cmd + V)
              </p>
              <ol className="list-decimal space-y-1 pl-5 text-[13px] text-muted">
                <li>On your job post, click &ldquo;Load more comments&rdquo; until they all show.</li>
                <li>Select from the first comment to the last, and copy. A page of search results works the same way.</li>
                <li>Paste here. {chosen ? `Everyone you tick goes on ${chosen.label} at Yet to speak.` : `Everyone you tick is added to ${BRAND_NAME}.`}</li>
              </ol>
            </div>
          </div>
          {err ? <p className="rounded-2xl bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{err}</p> : null}
          <p className="text-[12px] text-muted">
            {BRAND_NAME} never opens LinkedIn: it reads only what you paste, and keeps only the people you add, with their LinkedIn address and what they wrote.
          </p>
        </div>
      )}
    </Dialog>
  );
}

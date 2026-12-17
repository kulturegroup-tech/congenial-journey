"use client";

import { useEffect } from "react";

// CVs from a Gmail label: while a Covaro tab is open and visible, asks the server about once a minute
// to look for new ones, and straight away when the tab comes back. The server decides whether there's
// anything to do. Stops for this visit if Google isn't set up or nobody has turned it on.
const EVERY_MS = 60_000;
let last = 0;
let off = false;

export async function pingGmailIntake(force = false): Promise<{ brought?: number; read?: number; skipped?: string } | null> {
  if (off && !force) return null;
  if (!force && (document.visibilityState !== "visible" || Date.now() - last < EVERY_MS)) return null;
  last = Date.now();
  try {
    const r = await fetch("/api/google/gmail/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ force }), keepalive: !force });
    const j = (await r.json()) as { brought?: number; read?: number; skipped?: string };
    if (j?.skipped === "not-set-up" || j?.skipped === "not-ready" || j?.skipped === "nobody") off = true;
    return j;
  } catch {
    return null;
  }
}

export function GmailPing() {
  useEffect(() => {
    const kick = () => void pingGmailIntake();
    const first = setTimeout(kick, 9_000); // after the page and the calendar ping have settled
    const timer = setInterval(kick, EVERY_MS);
    document.addEventListener("visibilitychange", kick);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", kick);
    };
  }, []);
  return null;
}

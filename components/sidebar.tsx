"use client";

import Link from "@/components/fast-link";
import { usePathname } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { BriefcaseBusiness, Building2, CalendarDays, History, Inbox, IndianRupee, Search, Settings, Sun, Users } from "lucide-react";
import { BRAND_NAME, BRAND_SHORT } from "@/lib/brand";

// Work you do every day first, then the firm's books and set-up.
const groups = [
  {
    label: "Work",
    items: [
      { href: "/today", label: "Today", icon: Sun },
      { href: "/intake", label: "Intake", icon: Inbox },
      { href: "/recall", label: "Recall", icon: History },
      { href: "/mandates", label: "Mandates", icon: BriefcaseBusiness },
      { href: "/candidates", label: "Candidates", icon: Users },
    ],
  },
  {
    label: "Firm",
    items: [
      { href: "/clients", label: "Clients", icon: Building2 },
      { href: "/calendar", label: "Calendar", icon: CalendarDays },
      { href: "/billing", label: "Billing", icon: IndianRupee },
    ],
  },
  { label: "", items: [{ href: "/settings", label: "Settings", icon: Settings }] },
];

/** `badges` puts a small count beside a nav item, keyed by its address (Intake: how many wait to be checked). */
export function Sidebar({ footer, top, badges }: { footer?: ReactNode; top?: ReactNode; badges?: Record<string, ReactNode> }) {
  return (
    <aside className="forest-side sticky top-0 z-30 flex h-screen w-[248px] shrink-0 flex-col border-r border-line bg-side">
      <div className="flex items-center justify-between gap-1 pb-5 pl-5 pr-3 pt-6">
        <Link href="/today" className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-xl bg-accent text-[12px] font-semibold tracking-wide text-white">{BRAND_SHORT}</span>
          <span className="whitespace-nowrap text-[14px] font-semibold tracking-[-0.01em]">{BRAND_NAME}</span>
        </Link>
        {top}
      </div>
      <div className="px-3 pb-3">
        <Link href="/lookup" className="state flex items-center gap-2.5 rounded-xl bg-accent-soft/60 px-3 py-2 text-[13px] text-muted transition-colors hover:text-ink">
          <Search size={15} strokeWidth={1.75} />
          Find someone
          <kbd className="ml-auto font-sans text-[12px] text-faint">⌘K</kbd>
        </Link>
      </div>
      {/* The current URL is only known at request time on dynamic pages, so the active state streams in. */}
      <Suspense fallback={<NavList pathname="" badges={badges} />}>
        <LiveNav badges={badges} />
      </Suspense>
      <div className="border-t border-line px-4 py-4">{footer}</div>
    </aside>
  );
}

function LiveNav({ badges }: { badges?: Record<string, ReactNode> }) {
  return <NavList pathname={usePathname()} badges={badges} />;
}

function NavList({ pathname, badges }: { pathname: string; badges?: Record<string, ReactNode> }) {
  return (
    <nav className="flex-1 overflow-y-auto px-3">
      {groups.map((g, i) => (
        <div key={g.label || i} className={i ? "mt-3" : ""}>
          {g.label ? <p className="px-3 pb-1.5 pt-1 text-[12px] text-faint">{g.label}</p> : null}
          <div className="space-y-0.5">
            {g.items.map(({ href, label, icon: Icon }) => {
              const active = pathname === href || pathname.startsWith(href + "/") || (href === "/today" && pathname === "/");
              return (
                <Link
                  key={href}
                  href={href}
                  className={`state flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors ${active ? "bg-accent-soft font-semibold text-accent" : "font-medium text-muted hover:text-ink"}`}
                >
                  <Icon size={17} strokeWidth={active ? 2 : 1.75} />
                  {label}
                  {badges?.[href] ?? null}
                </Link>
              );
            })}
          </div>
        </div>
      ))}
    </nav>
  );
}

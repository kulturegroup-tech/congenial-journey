"use client";

import type { ReactNode } from "react";
import { CommandPalette } from "./command-palette";
import { ContextMenuProvider } from "./context-menu";
import { FreshOnReturn } from "./fresh-on-return";
import { ThemeWatcher } from "./theme";
import { CalendarPing } from "./calendar-ping";
import { GmailPing } from "./gmail-ping";
import { ListReadingProvider } from "./list-reading";
import { LogCallButton } from "./log-call";
import { NavProgress } from "./nav-progress";
import { Ripples } from "./motion";
import { ToastProvider } from "./toast";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <ContextMenuProvider>
        <ListReadingProvider>{children}</ListReadingProvider>
        <CommandPalette />
        <LogCallButton />
        <Ripples />
        <NavProgress />
        <FreshOnReturn />
        <ThemeWatcher />
        <CalendarPing />
        <GmailPing />
      </ContextMenuProvider>
    </ToastProvider>
  );
}

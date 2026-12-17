import type { Metadata } from "next";
import { Suspense } from "react";
import { ButtonLink } from "@/components/form";
import { Badge, Card, Page, PageHeader, Table, TableSkeleton } from "@/components/ui";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/lib/auth/member";
import { cvReaderKeySet } from "@/lib/ai/cv-reader";
import { AppearancePicker } from "@/components/theme";
import { googleConfig } from "@/lib/google/server";
import { BRAND_NAME } from "@/lib/brand";
import { ActiveToggle, AiLimitForm, CvReadingSwitch, FirmForm, GmailIntakeForm, GoogleConnect, LogoForm, MemberDialog, PinForm, PracticeAreaForm } from "./forms";
import { money, USD_TO_INR } from "@/lib/ai/pricing";
import { monthName } from "@/lib/format";

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Team, firm details for invoices, and defaults. Only admins can change the team and firm details."
        actions={<ButtonLink href="/settings/import">Import from Odoo / sheets</ButtonLink>}
      />
      <Page>
        <Suspense fallback={<TableSkeleton />}>
          <SettingsBody />
        </Suspense>
      </Page>
    </>
  );
}

async function SettingsBody() {
  const supabase = await createClient();
  const [session, team, settings, practices, google, syncState, gmailState, usage, spentNow] = await Promise.all([
    getSession(),
    supabase.from("team_members").select("id, full_name, email, is_admin, active").order("active", { ascending: false }).order("full_name"),
    supabase.from("settings").select("*").single(),
    supabase.from("practice_areas").select("name").eq("active", true).order("sort"),
    supabase.from("google_connections").select("member_id, google_email, status, connected_at, calendar_sync, gmail_intake, gmail_label_name"),
    supabase.from("calendar_sync_state").select("last_run_at, last_error").eq("id", true).maybeSingle(),
    supabase.from("gmail_intake_state").select("member_id, checked_at, brought_in, last_error"),
    supabase.from("v_ai_usage_by_month").select("*").order("month", { ascending: false }).limit(12),
    supabase.rpc("ai_cost_this_month"),
  ]);
  // The AI bill, month by month (newest first, the last three months that had any use).
  const byMonth = new Map<string, { month: string; cvs: number; lists: number; cost: number; unpriced: boolean }>();
  for (const u of usage.data ?? []) {
    if (!u.month) continue;
    const m = byMonth.get(u.month) ?? { month: u.month, cvs: 0, lists: 0, cost: 0, unpriced: false };
    if (u.feature === "cv_reader") m.cvs += u.ok_calls ?? 0;
    if (u.feature === "linkedin_list") m.lists += u.calls ?? 0;
    m.cost += Number(u.cost_usd ?? 0);
    m.unpriced ||= !!u.some_unpriced;
    byMonth.set(u.month, m);
  }
  const months = [...byMonth.values()].slice(0, 3);
  const limit = settings.data?.ai_monthly_limit_usd != null ? Number(settings.data.ai_monthly_limit_usd) : null;
  const spent = Number(spentNow.data ?? 0);
  const me = session.state === "member" ? session.member : null;
  const isAdmin = !!me?.is_admin;
  const googleOf = new Map((google.data ?? []).map((g) => [g.member_id, g]));
  const myGoogle = me ? (googleOf.get(me.id) ?? null) : null;
  const myGmailState = me ? ((gmailState.data ?? []).find((g) => g.member_id === me.id) ?? null) : null;

  return (
    <div className="max-w-4xl space-y-8">
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-semibold">Team</h2>
          {isAdmin ? <MemberDialog /> : null}
        </div>
        <Table head={["Name", "Email", "Role", "Google", ""]}>
          {(team.data ?? []).map((m) => (
            <tr key={m.id} className={m.active ? "" : "opacity-50"}>
              <td className="font-medium">
                {m.full_name} {m.id === me?.id ? <Badge>You</Badge> : null}
              </td>
              <td className="text-muted">{m.email}</td>
              <td>{m.is_admin ? <Badge tone="accent">Admin</Badge> : "Recruiter"}{m.active ? "" : " · inactive"}</td>
              <td className="text-[13px]">
                {googleOf.get(m.id)?.status === "connected" ? (
                  <Badge tone="ok">Connected</Badge>
                ) : googleOf.get(m.id)?.status === "broken" ? (
                  <Badge tone="warn">Reconnect</Badge>
                ) : (
                  <span className="text-faint">—</span>
                )}
              </td>
              <td className="whitespace-nowrap text-right">
                {isAdmin ? (
                  <span className="inline-flex gap-3">
                    <MemberDialog member={m} />
                    {m.id !== me?.id ? <ActiveToggle id={m.id} active={m.active} /> : null}
                  </span>
                ) : null}
              </td>
            </tr>
          ))}
        </Table>
        <p className="mt-2 text-[12px] text-muted">Deactivated members can&apos;t sign in to the workspace; their history stays.</p>
      </section>

      <section>
        <h2 className="mb-2.5 text-[16px] font-semibold">My PIN</h2>
        <Card className="p-4">
          <PinForm />
        </Card>
      </section>

      <section>
        <h2 className="mb-2.5 text-[16px] font-semibold">Firm details and defaults</h2>
        <Card className="p-5">{settings.data ? <FirmForm s={settings.data} canEdit={isAdmin} /> : <p className="text-muted">Couldn&apos;t load settings.</p>}</Card>
      </section>

      <section id="appearance" className="scroll-mt-24">
        <h2 className="mb-2.5 text-[16px] font-semibold">Appearance</h2>
        <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
          <p className="max-w-md text-[14px] text-muted">Light, dark, or follow this computer&apos;s setting. Saved on this computer only, so each person picks their own.</p>
          <AppearancePicker />
        </Card>
      </section>

      <section id="google" className="scroll-mt-24">
        <h2 className="mb-2.5 text-[16px] font-semibold">Google account</h2>
        <Card className="space-y-3 p-5">
          <p className="max-w-2xl text-[14px] text-muted">
            Connect your work Google account so {BRAND_NAME} can send CV shares from your Gmail, bring in CVs from a Gmail label, and keep calls and
            interviews in step with your Google Calendar. {BRAND_NAME} doesn&apos;t keep copies of your emails.
          </p>
          <GoogleConnect ready={!!googleConfig()} mine={myGoogle} lastSync={{ at: syncState.data?.last_run_at ?? null, error: syncState.data?.last_error ?? null }} />
          {myGoogle?.status === "connected" ? (
            <GmailIntakeForm
              on={!!myGoogle.gmail_intake}
              labelName={myGoogle.gmail_label_name}
              state={myGmailState}
              aiOn={!!settings.data?.ai_cv_reading}
            />
          ) : null}
        </Card>
      </section>

      <section id="logo" className="scroll-mt-24">
        <h2 className="mb-2.5 text-[16px] font-semibold">Logo</h2>
        <Card className="p-5">
          <LogoForm path={settings.data?.logo_path ?? null} canEdit={isAdmin} />
        </Card>
      </section>

      <section id="cv-reader" className="scroll-mt-24">
        <h2 className="mb-2.5 text-[16px] font-semibold">Reading with AI</h2>
        <Card className="space-y-4 p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-xl space-y-1.5 text-[14px]">
              <p>
                {settings.data?.ai_cv_reading ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}{" "}
                {cvReaderKeySet() ? <span className="text-muted">Set up on the server.</span> : <span className="text-warn">Not set up on the server yet.</span>}
              </p>
              <p className="text-muted">
                When on, CVs, LinkedIn profiles and pasted LinkedIn lists brought into {BRAND_NAME} are sent to an outside AI service, which reads out the
                name, contact details, firm, PQE, practice areas and a short Brief for the team to check. While off, nothing is sent.
              </p>
            </div>
            <CvReadingSwitch on={!!settings.data?.ai_cv_reading} canEdit={isAdmin} />
          </div>
          <div className="space-y-3 border-t border-line pt-4">
            <p className="font-medium">What it has cost</p>
            {months.length ? (
              <Table head={["Month", "CVs and profiles read", "LinkedIn lists read", "Cost"]}>
                {months.map((m) => (
                  <tr key={m.month}>
                    <td className="whitespace-nowrap font-medium">{monthName(m.month)}</td>
                    <td className="tabular-nums">{m.cvs}</td>
                    <td className="tabular-nums">{m.lists}</td>
                    <td className="whitespace-nowrap tabular-nums">
                      {money(m.cost)}
                      {m.unpriced ? <span className="block text-[12px] text-muted">plus calls to a model without a known price</span> : null}
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p className="text-[13px] text-muted">Nothing read with AI yet. Every call will show here, month by month.</p>
            )}
            {limit != null && spent >= limit ? (
              <p className="rounded-2xl bg-warn-soft px-4 py-2.5 text-[13px] text-warn">This month&apos;s limit is reached, so AI reading is paused until the 1st.</p>
            ) : null}
            <AiLimitForm limit={limit} canEdit={isAdmin} />
            <p className="text-[12px] text-muted">
              Counted from what the AI service reports for each call, at its published prices (in US dollars, with rupees at about ₹{USD_TO_INR} to the
              dollar). The service&apos;s own bill is the final word.
            </p>
          </div>
        </Card>
      </section>

      <section>
        <h2 className="mb-2.5 text-[16px] font-semibold">Practice areas</h2>
        <Card className="space-y-4 p-4">
          <div className="flex flex-wrap gap-1.5">
            {(practices.data ?? []).map((p) => (
              <Badge key={p.name}>{p.name}</Badge>
            ))}
          </div>
          <PracticeAreaForm />
        </Card>
      </section>
    </div>
  );
}

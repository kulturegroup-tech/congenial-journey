import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { syncGmailIntake } from "@/lib/google/gmail-intake";

// Open Covaro tabs ping this about once a minute (components/gmail-ping.tsx), and Intake's "Check now"
// with { force: true }. It does nothing unless Google is set up, someone has turned on CVs from a
// Gmail label, and nobody checked in the last 45 seconds (10 for Check now).
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) return NextResponse.json({ skipped: "signed-out" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { force?: unknown } | null;
  return NextResponse.json(await syncGmailIntake(supabase, { force: body?.force === true }));
}

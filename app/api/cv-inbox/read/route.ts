import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { readInboxRow } from "@/lib/cv-read";

// Reads one CV from Intake with Claude and stores what it found (lib/cv-read.ts). A route (not a Server
// Action) so Intake can read a few CVs side by side; Server Actions from one page run one at a time.
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
  const id = typeof body?.id === "string" ? body.id : null;
  if (!id) return NextResponse.json({ error: "Which CV?" }, { status: 400 });

  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims?.sub) return NextResponse.json({ error: "You're signed out. Sign in again." }, { status: 401 });

  const r = await readInboxRow(supabase, id);
  return r.ok ? NextResponse.json({ ok: true, name: r.name }) : NextResponse.json({ error: r.error }, { status: r.status });
}

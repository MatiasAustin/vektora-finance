import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/supabase";
import { acceptInvitationToken } from "@/lib/invitations";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export async function POST(request: NextRequest) {
  const adminDb = createAdminSupabase();
  if (!adminDb) {
    return NextResponse.json({ error: "Server belum terkonfigurasi." }, { status: 500 });
  }
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const token = typeof body.token === "string" ? body.token : "";
    const password = typeof body.password === "string" ? body.password : "";
    const res = await acceptInvitationToken(adminDb, token, password);
    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: 400 });
    }
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Gagal mengaktifkan akun." },
      { status: 500 }
    );
  }
}

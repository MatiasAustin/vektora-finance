import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/supabase";
import { verifyInvitationToken } from "@/lib/invitations";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token") ?? "";
  const adminDb = createAdminSupabase();
  if (!adminDb) {
    return NextResponse.json({ valid: false, error: "Server belum terkonfigurasi." }, { status: 500 });
  }
  const result = await verifyInvitationToken(adminDb, token);
  return NextResponse.json(result, { status: result.valid ? 200 : 400 });
}

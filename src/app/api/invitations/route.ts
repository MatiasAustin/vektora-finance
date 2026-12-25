import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase, createRouteHandlerSupabase, isSupabaseConfigured } from "@/lib/supabase";
import { createAndSendInvitation, listTeamInvitationStatus } from "@/lib/invitations";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

async function authorizeAdmin(request: NextRequest) {
  if (!isSupabaseConfigured) return { ok: true as const, userId: null as string | null };
  const supabase = createRouteHandlerSupabase(request);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "Sesi login tidak ditemukan." }, { status: 401 }),
    };
  }
  const { data: profile } = await supabase
    .from("profiles")
    .select("role, active")
    .eq("id", user.id)
    .maybeSingle();
  if (profile?.active === false || profile?.role !== "admin") {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Hanya Admin (Dirut) yang dapat mengelola undangan member tim." },
        { status: 403 }
      ),
    };
  }
  return { ok: true as const, userId: user.id };
}

export async function GET(request: NextRequest) {
  const auth = await authorizeAdmin(request);
  if (!auth.ok) return auth.response;
  const adminDb = createAdminSupabase();
  if (!adminDb) return NextResponse.json({ members: [] });
  try {
    const members = await listTeamInvitationStatus(adminDb);
    return NextResponse.json({ members });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Gagal memuat status undangan." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await authorizeAdmin(request);
  if (!auth.ok) return auth.response;
  const adminDb = createAdminSupabase();
  if (!adminDb) {
    return NextResponse.json({ error: "Supabase admin client belum terkonfigurasi." }, { status: 500 });
  }
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const originUrl =
      process.env.NEXT_PUBLIC_APP_URL?.trim() ||
      request.nextUrl.origin ||
      "https://vektora-finance.vercel.app";

    const res = await createAndSendInvitation(adminDb, {
      profileId: typeof body.profileId === "string" ? body.profileId : null,
      employeeId: typeof body.employeeId === "string" ? body.employeeId : null,
      email: typeof body.email === "string" ? body.email : "",
      originUrl,
      expiresInDays: body.expiresInDays !== undefined ? Number(body.expiresInDays) : 7,
      createdBy: auth.userId,
    });

    if (!res.ok) {
      return NextResponse.json({ error: res.error }, { status: 400 });
    }
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Gagal mengirim undangan." },
      { status: 500 }
    );
  }
}

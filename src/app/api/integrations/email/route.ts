import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase, createRouteHandlerSupabase, isSupabaseConfigured } from "@/lib/supabase";
import { getEmailServerConfig, saveEmailServerConfig, toSafeEmailConfig } from "@/lib/email";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

async function authorizeAdmin(request: NextRequest, requireWrite: boolean) {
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
    .select("role, is_accountant, active")
    .eq("id", user.id)
    .maybeSingle();
  if (profile?.active === false) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "Akun dinonaktifkan." }, { status: 403 }),
    };
  }
  const allowed = requireWrite
    ? profile?.role === "admin"
    : profile?.role === "admin" || (profile?.role === "management" && profile?.is_accountant === true);
  if (!allowed) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Hanya Admin (Dirut) yang dapat mengelola konfigurasi email pengirim." },
        { status: 403 }
      ),
    };
  }
  return { ok: true as const, userId: user.id };
}

export async function GET(request: NextRequest) {
  const auth = await authorizeAdmin(request, false);
  if (!auth.ok) return auth.response;
  const adminDb = createAdminSupabase();
  const { config, source } = await getEmailServerConfig(adminDb);
  return NextResponse.json(toSafeEmailConfig(config, source));
}

export async function PUT(request: NextRequest) {
  const auth = await authorizeAdmin(request, true);
  if (!auth.ok) return auth.response;
  const adminDb = createAdminSupabase();
  if (!adminDb) {
    return NextResponse.json({ error: "Supabase admin client belum terkonfigurasi." }, { status: 500 });
  }
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const saved = await saveEmailServerConfig(
      adminDb,
      {
        provider: body.provider === "smtp" ? "smtp" : "resend",
        fromEmail: typeof body.fromEmail === "string" ? body.fromEmail : undefined,
        resendApiKey: typeof body.resendApiKey === "string" ? body.resendApiKey : undefined,
        smtpHost: typeof body.smtpHost === "string" ? body.smtpHost : undefined,
        smtpPort: body.smtpPort !== undefined ? Number(body.smtpPort) : undefined,
        smtpUser: typeof body.smtpUser === "string" ? body.smtpUser : undefined,
        smtpPass: typeof body.smtpPass === "string" ? body.smtpPass : undefined,
        smtpSecure: typeof body.smtpSecure === "boolean" ? body.smtpSecure : undefined,
      },
      auth.userId
    );
    return NextResponse.json(saved);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Gagal menyimpan konfigurasi email." },
      { status: 400 }
    );
  }
}

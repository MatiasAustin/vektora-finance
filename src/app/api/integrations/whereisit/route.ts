import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabase, isSupabaseConfigured } from "@/lib/supabase";
import {
  getWhereIsItServerConfig,
  saveWhereIsItServerConfig,
  toSafeWhereIsItConfig,
} from "@/lib/whereisit-server";

export const dynamic = "force-dynamic";

async function authorizeRequest(request: NextRequest, requireWrite: boolean) {
  if (!isSupabaseConfigured) {
    return {
      ok: true as const,
      userId: null as string | null,
      supabase: null,
    };
  }

  const dummyResponse = NextResponse.next();
  const supabase = createServerSupabase(request, dummyResponse);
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

  if (profile?.role === "karyawan") {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Peran karyawan tidak memiliki akses ke integrasi keuangan." },
        { status: 403 }
      ),
    };
  }

  if (requireWrite) {
    const canConfigure =
      profile?.role === "admin" ||
      (profile?.role === "management" && profile?.is_accountant === true);
    if (!canConfigure) {
      return {
        ok: false as const,
        response: NextResponse.json(
          { error: "Hanya Admin (Dirut) atau Accountant yang boleh mengubah konfigurasi integrasi." },
          { status: 403 }
        ),
      };
    }
  }

  return { ok: true as const, userId: user.id, supabase };
}

export async function GET(request: NextRequest) {
  const auth = await authorizeRequest(request, false);
  if (!auth.ok) return auth.response;

  const cfg = await getWhereIsItServerConfig(auth.supabase);
  return NextResponse.json(toSafeWhereIsItConfig(cfg), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function PUT(request: NextRequest) {
  const auth = await authorizeRequest(request, true);
  if (!auth.ok) return auth.response;

  let body: { apiUrl?: unknown; apiKey?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Payload JSON tidak valid." }, { status: 400 });
  }

  const apiUrl = typeof body.apiUrl === "string" ? body.apiUrl : "";
  const apiKey = typeof body.apiKey === "string" ? body.apiKey : undefined;

  const result = await saveWhereIsItServerConfig({
    apiUrl,
    apiKey,
    userId: auth.userId,
    supabaseFallback: auth.supabase,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(result.config, { status: 200 });
}

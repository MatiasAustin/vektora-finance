import { NextResponse, type NextRequest } from "next/server";
import { createRouteHandlerSupabase, isSupabaseConfigured } from "@/lib/supabase";
import {
  getExternalIncomeServerConfig,
  saveExternalIncomeServerConfig,
  toSafeWhereIsItConfig,
} from "@/lib/whereisit-server";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

async function authorizeRequest(request: NextRequest, requireWrite: boolean) {
  if (!isSupabaseConfigured) {
    return { ok: true as const, userId: null as string | null, supabase: null };
  }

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

async function resolveBrandMeta(
  supabase: ReturnType<typeof createRouteHandlerSupabase> | null,
  brandId: string
): Promise<{ slug: string | null; name: string | null }> {
  if (!supabase || !brandId) return { slug: null, name: null };
  const { data } = await supabase
    .from("brands")
    .select("slug, name")
    .eq("id", brandId)
    .maybeSingle();
  return {
    slug: typeof data?.slug === "string" ? data.slug : null,
    name: typeof data?.name === "string" ? data.name : null,
  };
}

export async function GET(request: NextRequest) {
  const auth = await authorizeRequest(request, false);
  if (!auth.ok) return auth.response;

  const brandId = request.nextUrl.searchParams.get("brandId")?.trim() || "";
  if (!brandId) {
    return NextResponse.json({ error: "Parameter brandId wajib diisi." }, { status: 400 });
  }

  const meta = await resolveBrandMeta(auth.supabase, brandId);
  const cfg = await getExternalIncomeServerConfig({
    brandId,
    brandSlug: meta.slug,
    brandName: meta.name,
    supabaseFallback: auth.supabase,
  });

  return NextResponse.json(
    { brandId, ...toSafeWhereIsItConfig(cfg) },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function PUT(request: NextRequest) {
  const auth = await authorizeRequest(request, true);
  if (!auth.ok) return auth.response;

  let body: { brandId?: unknown; apiUrl?: unknown; apiKey?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Payload JSON tidak valid." }, { status: 400 });
  }

  const brandId = typeof body.brandId === "string" ? body.brandId.trim() : "";
  const apiUrl = typeof body.apiUrl === "string" ? body.apiUrl : "";
  const apiKey = typeof body.apiKey === "string" ? body.apiKey : undefined;

  if (!brandId) {
    return NextResponse.json({ error: "brandId wajib diisi." }, { status: 400 });
  }

  const meta = await resolveBrandMeta(auth.supabase, brandId);
  const result = await saveExternalIncomeServerConfig({
    brandId,
    brandSlug: meta.slug,
    brandName: meta.name,
    apiUrl,
    apiKey,
    userId: auth.userId,
    supabaseFallback: auth.supabase,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(
    { brandId, ...result.config },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

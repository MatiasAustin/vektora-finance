import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabase, isSupabaseConfigured } from "@/lib/supabase";
import { getExternalIncomeServerConfig } from "@/lib/whereisit-server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  let supabase = null;
  if (isSupabaseConfigured) {
    const dummyResponse = NextResponse.next();
    supabase = createServerSupabase(request, dummyResponse);
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: "Sesi login tidak ditemukan." }, { status: 401 });
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("role, is_accountant, active")
      .eq("id", user.id)
      .maybeSingle();

    if (profile?.active === false) {
      return NextResponse.json({ error: "Akun dinonaktifkan." }, { status: 403 });
    }

    const canConfigure =
      profile?.role === "admin" ||
      (profile?.role === "management" && profile?.is_accountant === true);
    if (!canConfigure) {
      return NextResponse.json(
        { error: "Hanya Admin (Dirut) atau Accountant yang boleh mengetes koneksi integrasi." },
        { status: 403 }
      );
    }
  }

  let body: { brandId?: unknown; apiUrl?: unknown; apiKey?: unknown } = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const brandId = typeof body.brandId === "string" ? body.brandId.trim() : "";
  let slug: string | null = null;
  let name: string | null = null;
  if (supabase && brandId) {
    const { data } = await supabase
      .from("brands")
      .select("slug, name")
      .eq("id", brandId)
      .maybeSingle();
    slug = typeof data?.slug === "string" ? data.slug : null;
    name = typeof data?.name === "string" ? data.name : null;
  }

  const saved = brandId
    ? await getExternalIncomeServerConfig({
        brandId,
        brandSlug: slug,
        brandName: name,
        supabaseFallback: supabase,
      })
    : { apiUrl: "", apiKey: "" };

  const candidateUrl =
    typeof body.apiUrl === "string" && body.apiUrl.trim() ? body.apiUrl.trim() : saved.apiUrl;
  const candidateKey =
    typeof body.apiKey === "string" && body.apiKey.trim() ? body.apiKey.trim() : saved.apiKey;

  if (!candidateUrl || !candidateKey) {
    return NextResponse.json(
      { ok: false, error: "URL API dan API Key wajib diisi sebelum mengetes koneksi." },
      { status: 400 }
    );
  }

  let testUrl: URL;
  try {
    testUrl = new URL(candidateUrl);
    if (testUrl.protocol !== "https:" && testUrl.protocol !== "http:") {
      throw new Error("Protocol harus http atau https");
    }
    testUrl.searchParams.set("limit", "1");
    testUrl.searchParams.set("status", "all");
  } catch {
    return NextResponse.json(
      { ok: false, error: "Format URL API tidak valid." },
      { status: 400 }
    );
  }

  try {
    const res = await fetch(testUrl.toString(), {
      method: "GET",
      headers: {
        "X-API-Key": candidateKey,
        Accept: "application/json",
      },
      cache: "no-store",
    });

    const text = await res.text();
    let payload: Record<string, unknown> | null = null;
    try {
      payload = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      payload = null;
    }

    if (!res.ok) {
      const upstreamMsg =
        payload && typeof payload.error === "string"
          ? payload.error
          : `Server eksternal merespons HTTP ${res.status}`;
      return NextResponse.json(
        { ok: false, status: res.status, error: upstreamMsg },
        { status: 200 }
      );
    }

    if (!payload || typeof payload !== "object" || !("summary" in payload)) {
      return NextResponse.json(
        {
          ok: false,
          status: res.status,
          error: "Endpoint merespons 200 OK tetapi format JSON tidak sesuai (summary tidak ditemukan).",
        },
        { status: 200 }
      );
    }

    const summary = payload.summary as { transactionCount?: number } | undefined;
    const pagination = payload.pagination as { total?: number } | undefined;
    const total = pagination?.total ?? summary?.transactionCount ?? 0;

    return NextResponse.json(
      {
        ok: true,
        status: res.status,
        message: `Koneksi berhasil! Terhubung ke ${name ?? "API Eksternal"} (${total} total transaksi tersedia).`,
        total,
      },
      { status: 200 }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gagal menghubungi endpoint eksternal.";
    return NextResponse.json({ ok: false, error: message }, { status: 200 });
  }
}

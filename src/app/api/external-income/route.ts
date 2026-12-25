import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabase, isSupabaseConfigured } from "@/lib/supabase";
import type { WhereIsItIncomeResponse, WhereIsItSource, WhereIsItStatus } from "@/lib/whereisit";
import { getExternalIncomeServerConfig } from "@/lib/whereisit-server";

export const dynamic = "force-dynamic";

const ALLOWED_SOURCES = new Set<WhereIsItSource>(["all", "store", "strava"]);
const ALLOWED_STATUSES = new Set<WhereIsItStatus>(["paid", "pending", "all"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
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
      .select("role, active")
      .eq("id", user.id)
      .maybeSingle();

    if (profile?.active === false) {
      return NextResponse.json({ error: "Akun dinonaktifkan." }, { status: 403 });
    }
    if (profile?.role === "karyawan") {
      return NextResponse.json(
        { error: "Peran karyawan tidak memiliki akses ke data pemasukan perusahaan." },
        { status: 403 }
      );
    }
  }

  const sp = request.nextUrl.searchParams;
  const brandId = sp.get("brandId")?.trim() || "";
  if (!brandId) {
    return NextResponse.json({ error: "Parameter brandId wajib diisi." }, { status: 400 });
  }

  let brandSlug: string | null = null;
  let brandName: string | null = null;
  if (supabase) {
    const { data: brand } = await supabase
      .from("brands")
      .select("slug, name")
      .eq("id", brandId)
      .maybeSingle();
    brandSlug = typeof brand?.slug === "string" ? brand.slug : null;
    brandName = typeof brand?.name === "string" ? brand.name : null;
  }

  const cfg = await getExternalIncomeServerConfig({
    brandId,
    brandSlug,
    brandName,
    supabaseFallback: supabase,
  });

  const endpoint = cfg.apiUrl;
  const apiKey = cfg.apiKey;

  if (!endpoint || !apiKey) {
    return NextResponse.json(
      {
        code: cfg.dbError ? "DB_ERROR" : "NOT_CONFIGURED",
        error: cfg.dbError
          ? `Gagal membaca konfigurasi dari database: ${cfg.dbError}`
          : `Integrasi API untuk ${brandName ?? "brand ini"} belum dikonfigurasi. Klik "Konfigurasi API" untuk mengatur URL & API Key.`,
      },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  let upstreamUrl: URL;
  try {
    upstreamUrl = new URL(endpoint);
  } catch {
    return NextResponse.json({ error: "URL API eksternal tidak valid." }, { status: 500 });
  }

  const startDate = sp.get("startDate") || sp.get("from");
  if (startDate) {
    if (!DATE_RE.test(startDate)) {
      return NextResponse.json(
        { error: "Format startDate/from harus YYYY-MM-DD (zona waktu Asia/Jakarta)." },
        { status: 400 }
      );
    }
    upstreamUrl.searchParams.set("startDate", startDate);
  }

  const endDate = sp.get("endDate") || sp.get("to");
  if (endDate) {
    if (!DATE_RE.test(endDate)) {
      return NextResponse.json(
        { error: "Format endDate/to harus YYYY-MM-DD (zona waktu Asia/Jakarta)." },
        { status: 400 }
      );
    }
    upstreamUrl.searchParams.set("endDate", endDate);
  }

  const rawSource = (sp.get("source") || "all").toLowerCase() as WhereIsItSource;
  if (!ALLOWED_SOURCES.has(rawSource)) {
    return NextResponse.json(
      { error: 'Parameter source harus salah satu dari: "all", "store", "strava".' },
      { status: 400 }
    );
  }
  upstreamUrl.searchParams.set("source", rawSource);

  const rawStatus = (sp.get("status") || "paid").toLowerCase() as WhereIsItStatus;
  if (!ALLOWED_STATUSES.has(rawStatus)) {
    return NextResponse.json(
      { error: 'Parameter status harus salah satu dari: "paid", "pending", "all".' },
      { status: 400 }
    );
  }
  upstreamUrl.searchParams.set("status", rawStatus);

  const rawLimit = sp.get("limit");
  const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 200;
  const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 1000) : 200;
  upstreamUrl.searchParams.set("limit", String(limit));

  const rawOffset = sp.get("offset");
  const parsedOffset = rawOffset ? Number.parseInt(rawOffset, 10) : 0;
  const offset = Number.isFinite(parsedOffset) ? Math.max(parsedOffset, 0) : 0;
  upstreamUrl.searchParams.set("offset", String(offset));

  if (sp.get("syncMayar") === "true") {
    upstreamUrl.searchParams.set("syncMayar", "true");
  }

  try {
    const res = await fetch(upstreamUrl.toString(), {
      method: "GET",
      headers: {
        "X-API-Key": apiKey,
        Accept: "application/json",
      },
      cache: "no-store",
    });

    const text = await res.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }

    if (!res.ok) {
      const upstreamMsg =
        payload && typeof payload === "object" && "error" in payload
          ? String((payload as { error?: unknown }).error)
          : `Server eksternal merespons HTTP ${res.status}`;
      return NextResponse.json({ error: upstreamMsg }, { status: res.status });
    }

    if (!payload || typeof payload !== "object") {
      return NextResponse.json(
        { error: "Respons dari API eksternal bukan JSON yang valid." },
        { status: 502 }
      );
    }

    return NextResponse.json(payload as WhereIsItIncomeResponse, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gagal menghubungi API eksternal.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

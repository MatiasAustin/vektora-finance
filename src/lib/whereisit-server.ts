import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase } from "@/lib/supabase";

export const DEFAULT_WHEREISIT_INCOME_API_URL =
  "https://whereisit-coral.vercel.app/api/finance/income";
export const WHEREISIT_INTEGRATION_KEY = "whereisit_income";

export interface WhereIsItServerConfig {
  apiUrl: string;
  apiKey: string;
  source: "database" | "env" | "none";
  updatedAt: string | null;
  dbError?: string | null;
}

export interface SafeWhereIsItConfig {
  configured: boolean;
  apiUrl: string;
  hasApiKey: boolean;
  maskedApiKey: string | null;
  source: "database" | "env" | "none";
  updatedAt: string | null;
  dbError?: string | null;
}

/** Mask API key agar aman ditampilkan di UI, mis. "wsi_fin_••••1234". */
export function maskApiKey(rawKey: string): string {
  const key = rawKey.trim();
  if (!key) return "";
  if (key.length <= 6) return "••••" + key.slice(-2);
  if (key.length <= 12) return key.slice(0, 3) + "••••" + key.slice(-4);
  const prefixLen = Math.min(8, Math.max(4, key.indexOf("_", 4) + 1 || 8));
  return `${key.slice(0, prefixLen)}••••${key.slice(-4)}`;
}

/**
 * Baca konfigurasi WhereIsIt dari database (app_settings key "whereisit_income")
 * terlebih dahulu, lalu fallback ke process.env.WHEREISIT_INCOME_API_URL /
 * process.env.WHEREISIT_FINANCE_API_KEY. KHUSUS SERVER.
 */
export async function getWhereIsItServerConfig(
  supabaseFallback?: SupabaseClient | null
): Promise<WhereIsItServerConfig> {
  const adminDb = createAdminSupabase();
  const db = adminDb ?? supabaseFallback ?? null;

  let dbUrl = "";
  let dbKey = "";
  let updatedAt: string | null = null;
  let dbError: string | null = null;

  if (db) {
    const { data, error } = await db
      .from("app_settings")
      .select("value, updated_at")
      .eq("key", WHEREISIT_INTEGRATION_KEY)
      .maybeSingle();

    if (error) {
      dbError = error.message;
      console.error("[whereisit-server] app_settings read error:", error.message);
    } else if (data?.value && typeof data.value === "object") {
      const val = data.value as Record<string, unknown>;
      if (typeof val.apiUrl === "string") dbUrl = val.apiUrl.trim();
      if (typeof val.apiKey === "string") dbKey = val.apiKey.trim();
      updatedAt = typeof data.updated_at === "string" ? data.updated_at : null;
    }
  } else {
    dbError = "Client database server tidak tersedia.";
  }

  const envUrl = process.env.WHEREISIT_INCOME_API_URL?.trim() || "";
  const envKey = process.env.WHEREISIT_FINANCE_API_KEY?.trim() || "";

  const apiUrl = dbUrl || envUrl || DEFAULT_WHEREISIT_INCOME_API_URL;
  const apiKey = dbKey || envKey;

  let source: "database" | "env" | "none" = "none";
  if (dbKey || dbUrl) source = "database";
  else if (envKey || envUrl) source = "env";

  return { apiUrl, apiKey, source, updatedAt, dbError };
}

export function toSafeWhereIsItConfig(cfg: WhereIsItServerConfig): SafeWhereIsItConfig {
  return {
    configured: Boolean(cfg.apiUrl && cfg.apiKey),
    apiUrl: cfg.apiUrl || DEFAULT_WHEREISIT_INCOME_API_URL,
    hasApiKey: Boolean(cfg.apiKey),
    maskedApiKey: cfg.apiKey ? maskApiKey(cfg.apiKey) : null,
    source: cfg.source,
    updatedAt: cfg.updatedAt,
    dbError: cfg.dbError ?? null,
  };
}

export async function saveWhereIsItServerConfig(params: {
  apiUrl: string;
  apiKey?: string;
  userId?: string | null;
  supabaseFallback?: SupabaseClient | null;
}): Promise<{ ok: true; config: SafeWhereIsItConfig } | { ok: false; error: string; status: number }> {
  const db = createAdminSupabase() ?? params.supabaseFallback ?? null;
  if (!db) {
    return {
      ok: false,
      error: "Database Supabase belum terkonfigurasi di server.",
      status: 503,
    };
  }

  const cleanUrl = params.apiUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Protocol harus http atau https");
    }
  } catch {
    return {
      ok: false,
      error: "URL API WhereIsIt tidak valid. Gunakan URL lengkap (https://...).",
      status: 400,
    };
  }

  // Pertahankan apiKey lama di DB jika user mengosongkan input password saat update URL saja
  const existing = await getWhereIsItServerConfig(params.supabaseFallback);
  const incomingKey = params.apiKey?.trim() || "";
  const finalKey = incomingKey || existing.apiKey;

  if (!finalKey) {
    return {
      ok: false,
      error: "API Key WhereIsIt wajib diisi.",
      status: 400,
    };
  }

  const now = new Date().toISOString();
  const { data: savedRow, error } = await db
    .from("app_settings")
    .upsert(
      {
        key: WHEREISIT_INTEGRATION_KEY,
        value: {
          apiUrl: parsed.toString(),
          apiKey: finalKey,
        },
        updated_at: now,
        updated_by: params.userId ?? null,
      },
      { onConflict: "key" }
    )
    .select("key, updated_at")
    .single();

  if (error || !savedRow) {
    return {
      ok: false,
      error: `Gagal menyimpan ke database: ${error?.message ?? "Baris tidak tersimpan (cek RLS app_settings)."}`,
      status: 500,
    };
  }

  return {
    ok: true,
    config: toSafeWhereIsItConfig({
      apiUrl: parsed.toString(),
      apiKey: finalKey,
      source: "database",
      updatedAt: savedRow.updated_at ?? now,
    }),
  };
}

// ---------- Multi-Brand External Income Config ----------
export function externalIncomeKey(brandId: string): string {
  return `external_income:${brandId}`;
}

export async function getExternalIncomeServerConfig(params: {
  brandId: string;
  brandSlug?: string | null;
  brandName?: string | null;
  supabaseFallback?: SupabaseClient | null;
}): Promise<WhereIsItServerConfig> {
  const adminDb = createAdminSupabase();
  const db = adminDb ?? params.supabaseFallback ?? null;

  let dbUrl = "";
  let dbKey = "";
  let updatedAt: string | null = null;
  let dbError: string | null = null;

  if (db && params.brandId) {
    const { data, error } = await db
      .from("app_settings")
      .select("value, updated_at")
      .eq("key", externalIncomeKey(params.brandId))
      .maybeSingle();

    if (error) {
      dbError = error.message;
      console.error("[external-income] app_settings read error:", error.message);
    } else if (data?.value && typeof data.value === "object") {
      const val = data.value as Record<string, unknown>;
      if (typeof val.apiUrl === "string") dbUrl = val.apiUrl.trim();
      if (typeof val.apiKey === "string") dbKey = val.apiKey.trim();
      updatedAt = typeof data.updated_at === "string" ? data.updated_at : null;
    }
  } else if (!db) {
    dbError = "Client database server tidak tersedia.";
  }

  if (dbKey || dbUrl) {
    return {
      apiUrl: dbUrl,
      apiKey: dbKey,
      source: "database",
      updatedAt,
      dbError,
    };
  }

  // Fallback ke konfigurasi legacy WhereIsIt jika brand adalah WhereIsIt
  const isWhereIsIt =
    params.brandSlug?.toLowerCase() === "whereisit" ||
    Boolean(params.brandName?.toLowerCase().includes("whereisit"));

  if (isWhereIsIt) {
    return getWhereIsItServerConfig(params.supabaseFallback);
  }

  return {
    apiUrl: "",
    apiKey: "",
    source: "none",
    updatedAt: null,
    dbError,
  };
}

export async function saveExternalIncomeServerConfig(params: {
  brandId: string;
  brandSlug?: string | null;
  brandName?: string | null;
  apiUrl: string;
  apiKey?: string;
  userId?: string | null;
  supabaseFallback?: SupabaseClient | null;
}): Promise<{ ok: true; config: SafeWhereIsItConfig } | { ok: false; error: string; status: number }> {
  if (!params.brandId?.trim()) {
    return { ok: false, error: "brandId wajib dipilih.", status: 400 };
  }

  const db = createAdminSupabase() ?? params.supabaseFallback ?? null;
  if (!db) {
    return {
      ok: false,
      error: "Database Supabase belum terkonfigurasi di server.",
      status: 503,
    };
  }

  const cleanUrl = params.apiUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(cleanUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("Protocol harus http atau https");
    }
  } catch {
    return {
      ok: false,
      error: "URL API Income Eksternal tidak valid. Gunakan URL lengkap (https://...).",
      status: 400,
    };
  }

  const existing = await getExternalIncomeServerConfig({
    brandId: params.brandId,
    brandSlug: params.brandSlug,
    brandName: params.brandName,
    supabaseFallback: params.supabaseFallback,
  });
  const incomingKey = params.apiKey?.trim() || "";
  const finalKey = incomingKey || existing.apiKey;

  if (!finalKey) {
    return { ok: false, error: "API Key wajib diisi.", status: 400 };
  }

  const now = new Date().toISOString();
  const { data: savedRow, error } = await db
    .from("app_settings")
    .upsert(
      {
        key: externalIncomeKey(params.brandId),
        value: {
          apiUrl: parsed.toString(),
          apiKey: finalKey,
        },
        updated_at: now,
        updated_by: params.userId ?? null,
      },
      { onConflict: "key" }
    )
    .select("key, updated_at")
    .single();

  if (error || !savedRow) {
    return {
      ok: false,
      error: `Gagal menyimpan ke database: ${error?.message ?? "Baris tidak tersimpan (cek RLS app_settings)."}`,
      status: 500,
    };
  }

  return {
    ok: true,
    config: toSafeWhereIsItConfig({
      apiUrl: parsed.toString(),
      apiKey: finalKey,
      source: "database",
      updatedAt: savedRow.updated_at ?? now,
    }),
  };
}


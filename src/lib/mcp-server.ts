import crypto from "crypto";
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase } from "@/lib/supabase";
import { maskApiKey } from "@/lib/whereisit-server";

export const MCP_SETTINGS_KEY = "mcp_server";

export interface McpServerConfig {
  enabled: boolean;
  apiKey: string;
  source: "database" | "env" | "none";
  updatedAt: string | null;
  dbError?: string | null;
}

export function generateMcpToken(): string {
  return `vkt_mcp_${crypto.randomBytes(20).toString("hex")}`;
}

export async function getMcpServerConfig(
  supabaseFallback?: SupabaseClient | null
): Promise<McpServerConfig> {
  const db = createAdminSupabase() ?? supabaseFallback ?? null;
  let dbKey = "";
  let dbEnabled = true;
  let updatedAt: string | null = null;
  let dbError: string | null = null;

  if (db) {
    const { data, error } = await db
      .from("app_settings")
      .select("value, updated_at")
      .eq("key", MCP_SETTINGS_KEY)
      .maybeSingle();

    if (error) {
      dbError = error.message;
    } else if (data?.value && typeof data.value === "object") {
      const val = data.value as Record<string, unknown>;
      if (typeof val.apiKey === "string") dbKey = val.apiKey.trim();
      if (typeof val.enabled === "boolean") dbEnabled = val.enabled;
      updatedAt = typeof data.updated_at === "string" ? data.updated_at : null;
    }
  }

  const envKey = process.env.VEKTORA_MCP_API_KEY?.trim() || "";
  const apiKey = dbKey || envKey;

  let source: "database" | "env" | "none" = "none";
  if (dbKey) source = "database";
  else if (envKey) source = "env";

  return {
    enabled: dbEnabled,
    apiKey,
    source,
    updatedAt,
    dbError,
  };
}

export function toSafeMcpConfig(cfg: McpServerConfig) {
  return {
    configured: Boolean(cfg.apiKey),
    enabled: cfg.enabled,
    maskedApiKey: cfg.apiKey ? maskApiKey(cfg.apiKey) : null,
    source: cfg.source,
    updatedAt: cfg.updatedAt,
    dbError: cfg.dbError ?? null,
  };
}

export async function saveMcpServerConfig(params: {
  enabled?: boolean;
  apiKey?: string;
  regenerate?: boolean;
  userId?: string | null;
  supabaseFallback?: SupabaseClient | null;
}) {
  const db = createAdminSupabase() ?? params.supabaseFallback ?? null;
  if (!db) {
    return {
      ok: false as const,
      error: "Database Supabase belum terkonfigurasi di server.",
      status: 503,
    };
  }

  const existing = await getMcpServerConfig(params.supabaseFallback);
  let nextKey = existing.apiKey;
  let plainTokenToReturn: string | null = null;

  if (params.regenerate) {
    nextKey = generateMcpToken();
    plainTokenToReturn = nextKey;
  } else if (params.apiKey && params.apiKey.trim()) {
    nextKey = params.apiKey.trim();
    plainTokenToReturn = nextKey;
  }

  if (!nextKey) {
    nextKey = generateMcpToken();
    plainTokenToReturn = nextKey;
  }

  const nextEnabled = typeof params.enabled === "boolean" ? params.enabled : existing.enabled;
  const now = new Date().toISOString();

  const { data: savedRow, error } = await db
    .from("app_settings")
    .upsert(
      {
        key: MCP_SETTINGS_KEY,
        value: {
          enabled: nextEnabled,
          apiKey: nextKey,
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
      ok: false as const,
      error: `Gagal menyimpan konfigurasi MCP: ${error?.message ?? "Baris tidak tersimpan."}`,
      status: 500,
    };
  }

  return {
    ok: true as const,
    plainToken: plainTokenToReturn,
    config: toSafeMcpConfig({
      enabled: nextEnabled,
      apiKey: nextKey,
      source: "database",
      updatedAt: savedRow.updated_at ?? now,
    }),
  };
}

export function extractBearerOrApiKey(request: NextRequest): string {
  const authHeader = request.headers.get("authorization") || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    return authHeader.slice(7).trim();
  }
  return (request.headers.get("x-api-key") || "").trim();
}

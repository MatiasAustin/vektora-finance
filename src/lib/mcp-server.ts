import crypto from "crypto";
import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabase } from "@/lib/supabase";
import { maskApiKey } from "@/lib/whereisit-server";

export const MCP_SETTINGS_KEY = "mcp_server";

export interface McpTokenRecord {
  id: string;
  name: string;
  apiKey: string;
  createdAt: string;
}

export interface SafeMcpToken {
  id: string;
  name: string;
  maskedApiKey: string;
  createdAt: string;
}

export interface McpServerConfig {
  enabled: boolean;
  tokens: McpTokenRecord[];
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
  let dbEnabled = true;
  let tokens: McpTokenRecord[] = [];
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
      if (typeof val.enabled === "boolean") dbEnabled = val.enabled;
      updatedAt = typeof data.updated_at === "string" ? data.updated_at : null;

      if (Array.isArray(val.tokens)) {
        tokens = val.tokens
          .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === "object"))
          .map((t, idx) => ({
            id: typeof t.id === "string" && t.id ? t.id : `tok_${idx}`,
            name: typeof t.name === "string" && t.name.trim() ? t.name.trim() : "Token MCP",
            apiKey: typeof t.apiKey === "string" ? t.apiKey.trim() : "",
            createdAt:
              typeof t.createdAt === "string" && t.createdAt
                ? t.createdAt
                : updatedAt ?? new Date().toISOString(),
          }))
          .filter((t) => Boolean(t.apiKey));
      } else if (typeof val.apiKey === "string" && val.apiKey.trim()) {
        // Kompatibilitas mundur: format lama single apiKey
        tokens = [
          {
            id: "legacy_default",
            name: "Token Utama",
            apiKey: val.apiKey.trim(),
            createdAt: updatedAt ?? new Date().toISOString(),
          },
        ];
      }
    }
  }

  const envKey = process.env.VEKTORA_MCP_API_KEY?.trim() || "";
  if (envKey && !tokens.some((t) => t.apiKey === envKey)) {
    tokens.push({
      id: "env_var",
      name: "Env Var (VEKTORA_MCP_API_KEY)",
      apiKey: envKey,
      createdAt: updatedAt ?? new Date().toISOString(),
    });
  }

  let source: "database" | "env" | "none" = "none";
  if (tokens.some((t) => t.id !== "env_var")) source = "database";
  else if (envKey) source = "env";

  return {
    enabled: dbEnabled,
    tokens,
    source,
    updatedAt,
    dbError,
  };
}

export function toSafeMcpConfig(cfg: McpServerConfig) {
  const safeTokens: SafeMcpToken[] = cfg.tokens.map((t) => ({
    id: t.id,
    name: t.name,
    maskedApiKey: maskApiKey(t.apiKey),
    createdAt: t.createdAt,
  }));

  return {
    configured: safeTokens.length > 0,
    enabled: cfg.enabled,
    tokens: safeTokens,
    maskedApiKey: safeTokens[0]?.maskedApiKey ?? null,
    source: cfg.source,
    updatedAt: cfg.updatedAt,
    dbError: cfg.dbError ?? null,
  };
}

export async function createMcpTokenEntry(params: {
  name?: string;
  userId?: string | null;
  supabaseFallback?: SupabaseClient | null;
}) {
  const db = createAdminSupabase() ?? params.supabaseFallback ?? null;
  if (!db) {
    return { ok: false as const, error: "Database Supabase belum terkonfigurasi.", status: 503 };
  }

  const existing = await getMcpServerConfig(params.supabaseFallback);
  const dbTokens = existing.tokens.filter((t) => t.id !== "env_var");
  const plainToken = generateMcpToken();
  const now = new Date().toISOString();

  const newEntry: McpTokenRecord = {
    id: crypto.randomBytes(6).toString("hex"),
    name: params.name?.trim() || `Client ${dbTokens.length + 1}`,
    apiKey: plainToken,
    createdAt: now,
  };

  const nextTokens = [newEntry, ...dbTokens];
  const { data: savedRow, error } = await db
    .from("app_settings")
    .upsert(
      {
        key: MCP_SETTINGS_KEY,
        value: {
          enabled: existing.enabled,
          tokens: nextTokens,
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
      error: `Gagal menyimpan token MCP: ${error?.message ?? "Baris tidak tersimpan."}`,
      status: 500,
    };
  }

  return {
    ok: true as const,
    plainToken,
    createdTokenId: newEntry.id,
    config: toSafeMcpConfig({
      enabled: existing.enabled,
      tokens: nextTokens,
      source: "database",
      updatedAt: savedRow.updated_at ?? now,
    }),
  };
}

export async function revokeMcpTokenEntry(params: {
  tokenId: string;
  userId?: string | null;
  supabaseFallback?: SupabaseClient | null;
}) {
  const db = createAdminSupabase() ?? params.supabaseFallback ?? null;
  if (!db) {
    return { ok: false as const, error: "Database Supabase belum terkonfigurasi.", status: 503 };
  }

  const existing = await getMcpServerConfig(params.supabaseFallback);
  const dbTokens = existing.tokens.filter((t) => t.id !== "env_var" && t.id !== params.tokenId);
  const now = new Date().toISOString();

  const { data: savedRow, error } = await db
    .from("app_settings")
    .upsert(
      {
        key: MCP_SETTINGS_KEY,
        value: {
          enabled: existing.enabled,
          tokens: dbTokens,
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
      error: `Gagal mencabut token MCP: ${error?.message ?? "Baris tidak tersimpan."}`,
      status: 500,
    };
  }

  return {
    ok: true as const,
    config: toSafeMcpConfig({
      enabled: existing.enabled,
      tokens: dbTokens,
      source: dbTokens.length > 0 ? "database" : "none",
      updatedAt: savedRow.updated_at ?? now,
    }),
  };
}

export async function toggleMcpEnabledSetting(params: {
  enabled: boolean;
  userId?: string | null;
  supabaseFallback?: SupabaseClient | null;
}) {
  const db = createAdminSupabase() ?? params.supabaseFallback ?? null;
  if (!db) {
    return { ok: false as const, error: "Database Supabase belum terkonfigurasi.", status: 503 };
  }

  const existing = await getMcpServerConfig(params.supabaseFallback);
  const dbTokens = existing.tokens.filter((t) => t.id !== "env_var");
  const now = new Date().toISOString();

  const { data: savedRow, error } = await db
    .from("app_settings")
    .upsert(
      {
        key: MCP_SETTINGS_KEY,
        value: {
          enabled: params.enabled,
          tokens: dbTokens,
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
      error: `Gagal mengubah status MCP: ${error?.message ?? "Baris tidak tersimpan."}`,
      status: 500,
    };
  }

  return {
    ok: true as const,
    config: toSafeMcpConfig({
      enabled: params.enabled,
      tokens: dbTokens,
      source: dbTokens.length > 0 ? "database" : "none",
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

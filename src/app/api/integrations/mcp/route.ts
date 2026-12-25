import { NextResponse, type NextRequest } from "next/server";
import { createRouteHandlerSupabase, isSupabaseConfigured } from "@/lib/supabase";
import {
  createMcpTokenEntry,
  getMcpServerConfig,
  revokeMcpTokenEntry,
  toggleMcpEnabledSetting,
  toSafeMcpConfig,
} from "@/lib/mcp-server";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

async function authorizeAdmin(request: NextRequest) {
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
    .select("role, active")
    .eq("id", user.id)
    .maybeSingle();

  if (profile?.active === false || profile?.role !== "admin") {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Hanya Admin (Dirut) yang dapat mengelola konfigurasi MCP Server." },
        { status: 403 }
      ),
    };
  }

  return { ok: true as const, userId: user.id, supabase };
}

export async function GET(request: NextRequest) {
  const auth = await authorizeAdmin(request);
  if (!auth.ok) return auth.response;

  const cfg = await getMcpServerConfig(auth.supabase);
  return NextResponse.json(toSafeMcpConfig(cfg), {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function PUT(request: NextRequest) {
  const auth = await authorizeAdmin(request);
  if (!auth.ok) return auth.response;

  let body: {
    action?: unknown;
    name?: unknown;
    tokenId?: unknown;
    enabled?: unknown;
    regenerate?: unknown;
  } = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const action = typeof body.action === "string" ? body.action : "";

  if (action === "revoke" && typeof body.tokenId === "string") {
    const result = await revokeMcpTokenEntry({
      tokenId: body.tokenId,
      userId: auth.userId,
      supabaseFallback: auth.supabase,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json(result.config, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  }

  if (action === "toggle" && typeof body.enabled === "boolean") {
    const result = await toggleMcpEnabledSetting({
      enabled: body.enabled,
      userId: auth.userId,
      supabaseFallback: auth.supabase,
    });
    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json(result.config, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  }

  // Default / action === "create" / regenerate: buat token baru tanpa menghapus token lama
  const result = await createMcpTokenEntry({
    name: typeof body.name === "string" ? body.name : undefined,
    userId: auth.userId,
    supabaseFallback: auth.supabase,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json(
    {
      ...result.config,
      plainToken: result.plainToken,
      createdTokenId: result.createdTokenId,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

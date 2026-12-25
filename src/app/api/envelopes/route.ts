import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase, createRouteHandlerSupabase, isSupabaseConfigured } from "@/lib/supabase";
import {
  getBrandEnvelopeBalances,
  markReserveTransferred,
  recordRetainedEarningsUsage,
} from "@/lib/envelopes";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

async function authorize(request: NextRequest, requireWrite: boolean) {
  if (!isSupabaseConfigured) {
    return { ok: true as const, userId: null as string | null, userName: "Admin" };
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
    .select("role, full_name, is_accountant, active")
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
        { error: "Peran karyawan tidak memiliki akses ke saldo amplop." },
        { status: 403 }
      ),
    };
  }
  if (requireWrite) {
    const canWrite =
      profile?.role === "admin" ||
      (profile?.role === "management" && profile?.is_accountant === true);
    if (!canWrite) {
      return {
        ok: false as const,
        response: NextResponse.json(
          { error: "Hanya Admin atau Accountant yang boleh mencatat aksi ini." },
          { status: 403 }
        ),
      };
    }
  }
  return {
    ok: true as const,
    userId: user.id,
    userName: profile?.full_name || user.email || "Admin",
  };
}

export async function GET(request: NextRequest) {
  const auth = await authorize(request, false);
  if (!auth.ok) return auth.response;
  const adminDb = createAdminSupabase();
  if (!adminDb) return NextResponse.json({ envelopesByBrand: [] });

  try {
    const brandId = request.nextUrl.searchParams.get("brandId")?.trim() || "all";
    if (brandId && brandId !== "all") {
      const item = await getBrandEnvelopeBalances(adminDb, brandId);
      return NextResponse.json({ envelopesByBrand: [item] });
    }
    const { data: brands } = await adminDb
      .from("brands")
      .select("id")
      .eq("is_active", true)
      .order("name");
    const items = await Promise.all(
      (brands ?? []).map((b: { id: string }) => getBrandEnvelopeBalances(adminDb, b.id))
    );
    return NextResponse.json({ envelopesByBrand: items });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Gagal memuat saldo amplop." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await authorize(request, true);
  if (!auth.ok) return auth.response;
  const adminDb = createAdminSupabase();
  if (!adminDb) {
    return NextResponse.json({ error: "Supabase admin client belum terkonfigurasi." }, { status: 500 });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = typeof body.action === "string" ? body.action.trim() : "";

    if (action === "use_retained") {
      const result = await recordRetainedEarningsUsage(adminDb, {
        brandId: typeof body.brandId === "string" ? body.brandId : "",
        amount: Number(body.amount),
        date: typeof body.date === "string" ? body.date : "",
        reason: typeof body.reason === "string" ? body.reason : "",
        createdBy: auth.userId,
        createdByName: auth.userName,
      });
      return NextResponse.json(result);
    }

    if (action === "mark_transferred") {
      const result = await markReserveTransferred(adminDb, {
        bookClosingId: typeof body.bookClosingId === "string" ? body.bookClosingId : "",
        transferredByName: auth.userName,
        notes: typeof body.notes === "string" ? body.notes : undefined,
      });
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: `Action tidak dikenal: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Gagal memproses aksi saldo amplop." },
      { status: 400 }
    );
  }
}

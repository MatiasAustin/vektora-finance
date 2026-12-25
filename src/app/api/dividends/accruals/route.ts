import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase, createRouteHandlerSupabase, isSupabaseConfigured } from "@/lib/supabase";
import {
  deleteUnpaidAccrualsForClosing,
  disburseAnnualDividends,
  listDividendAccruals,
  recordClosingDividendAccruals,
} from "@/lib/dividend-accruals";
import {
  accumulateDividendAccruals,
  latestFeeSplitsByBrand,
  type BookClosingRow,
  type DividendAccrualStatus,
  type FeeSplitRow,
} from "@/lib/types";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

async function authorize(request: NextRequest, requireWrite: boolean) {
  if (!isSupabaseConfigured) {
    return { ok: true as const };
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
        { error: "Peran karyawan tidak memiliki akses ke data dividen." },
        { status: 403 }
      ),
    };
  }

  if (requireWrite) {
    const canWrite = profile?.role === "admin" || profile?.role === "management";
    if (!canWrite) {
      return {
        ok: false as const,
        response: NextResponse.json(
          { error: "Hanya Admin atau Management yang boleh mengubah accrual/pencairan dividen." },
          { status: 403 }
        ),
      };
    }
  }

  return { ok: true as const };
}

export async function GET(request: NextRequest) {
  const auth = await authorize(request, false);
  if (!auth.ok) return auth.response;

  const adminDb = createAdminSupabase();
  if (!adminDb) {
    return NextResponse.json({ accruals: [], accumulationByRecipient: [] });
  }

  try {
    const sp = request.nextUrl.searchParams;
    const brandId = sp.get("brandId")?.trim() || undefined;
    const fiscalYearRaw = sp.get("fiscalYear")?.trim();
    const fiscalYear = fiscalYearRaw ? Number(fiscalYearRaw) : undefined;
    const statusRaw = sp.get("status")?.trim();
    const status =
      statusRaw === "tercatat" || statusRaw === "cair" ? (statusRaw as DividendAccrualStatus) : undefined;

    const accruals = await listDividendAccruals(adminDb, { brandId, fiscalYear, status });
    const accumulationByRecipient = accumulateDividendAccruals(accruals, { brandId, fiscalYear });
    return NextResponse.json({ accruals, accumulationByRecipient });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gagal memuat accrual dividen.";
    return NextResponse.json({ error: message }, { status: 500 });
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

    if (action === "record_closing") {
      const bookClosingId = typeof body.bookClosingId === "string" ? body.bookClosingId.trim() : "";
      if (!bookClosingId) {
        return NextResponse.json({ error: "bookClosingId wajib diisi." }, { status: 400 });
      }
      const { data: closing, error: cErr } = await adminDb
        .from("book_closings")
        .select("*")
        .eq("id", bookClosingId)
        .single();
      if (cErr || !closing) {
        return NextResponse.json({ error: cErr?.message || "Tutup buku tidak ditemukan." }, { status: 404 });
      }
      const { data: splits } = await adminDb
        .from("fee_splits")
        .select("*")
        .eq("brand_id", closing.brand_id)
        .order("effective_from", { ascending: false });
      const latestSplit = latestFeeSplitsByBrand((splits ?? []) as FeeSplitRow[])[0] ?? null;
      const result = await recordClosingDividendAccruals(
        adminDb,
        closing as BookClosingRow,
        latestSplit
      );
      return NextResponse.json(result);
    }

    if (action === "delete_closing") {
      const bookClosingId = typeof body.bookClosingId === "string" ? body.bookClosingId.trim() : "";
      if (!bookClosingId) {
        return NextResponse.json({ error: "bookClosingId wajib diisi." }, { status: 400 });
      }
      const deletedCount = await deleteUnpaidAccrualsForClosing(adminDb, bookClosingId);
      return NextResponse.json({ deletedCount });
    }

    if (action === "disburse_year") {
      const brandId = typeof body.brandId === "string" ? body.brandId.trim() : "";
      const fiscalYear = Number(body.fiscalYear);
      if (!brandId || !Number.isInteger(fiscalYear)) {
        return NextResponse.json(
          { error: "brandId dan fiscalYear (angka) wajib diisi." },
          { status: 400 }
        );
      }
      const result = await disburseAnnualDividends(adminDb, {
        brandId,
        fiscalYear,
        disbursementDate: typeof body.disbursementDate === "string" ? body.disbursementDate : undefined,
        paymentMethod: typeof body.paymentMethod === "string" ? body.paymentMethod : undefined,
        notes: typeof body.notes === "string" ? body.notes : undefined,
      });
      return NextResponse.json(result);
    }

    return NextResponse.json({ error: `Action tidak dikenal: ${action}` }, { status: 400 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Gagal memproses accrual dividen.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

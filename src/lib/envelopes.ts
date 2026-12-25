import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { listDividendAccruals } from "@/lib/dividend-accruals";
import { formatIDR } from "@/lib/format";
import {
  accumulateDividendAccruals,
  summarize,
  type BookClosingRow,
  type TransactionRow,
} from "@/lib/types";

const USAGES_FALLBACK_KEY = "retained_earnings_usages";
const TRANSFERS_FALLBACK_KEY = "book_closing_reserve_transfers";

export interface RetainedEarningsUsage {
  id: string;
  brand_id: string;
  amount: number;
  usage_date: string;
  reason: string;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string;
}

export interface ReserveTransferRecord {
  book_closing_id: string;
  brand_id: string;
  transferred: boolean;
  transferred_at: string | null;
  transferred_by_name: string | null;
  notes: string | null;
  created_at: string;
}

export interface BrandEnvelopeBalance {
  brandId: string;
  brandName: string;
  totalBookCash: number;
  envelopes: {
    operatingCash: number;
    dividendReserve: number;
    retainedEarnings: number;
    unpaidManagementFee: number;
  };
  dividendByRecipient: {
    recipientName: string;
    amount: number;
  }[];
  retainedDetails: {
    accumulated: number;
    used: number;
    remaining: number;
    usages: RetainedEarningsUsage[];
  };
  warning: {
    isBreaching: boolean;
    breachAmount: number;
    totalReserves: number;
    message: string | null;
  };
  reserveTransfers: ReserveTransferRecord[];
}

function isMissingTableError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const code = err.code ?? "";
  const msg = (err.message ?? "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("could not find the table")
  );
}

function isManagementFeeTxn(t: TransactionRow): boolean {
  if (t.kind !== "expense" || t.payment_status !== "sudah_dibayar" || t.liability_id) return false;
  const cat = (t.category ?? "").trim().toLowerCase();
  if (cat === "management fee") return true;
  if (cat === "dividen") return false;
  const ref = (t.ref ?? "").trim().toUpperCase();
  if (ref.startsWith("MFEE|")) return true;
  if (ref.startsWith("DIV|")) return false;
  if (!cat || cat === "operasional" || cat === "lainnya") {
    return /\b(management\s*fee|mgmt\s*fee)\b/i.test(t.description ?? "");
  }
  return false;
}

export async function listRetainedUsages(
  adminDb: SupabaseClient,
  brandId?: string
): Promise<RetainedEarningsUsage[]> {
  let q = adminDb
    .from("retained_earnings_usages")
    .select("*")
    .order("usage_date", { ascending: false })
    .order("created_at", { ascending: false });
  if (brandId) q = q.eq("brand_id", brandId);
  const { data, error } = await q;
  if (!error) return (data ?? []) as RetainedEarningsUsage[];
  if (!isMissingTableError(error)) throw new Error(error.message);

  const { data: setting } = await adminDb
    .from("app_settings")
    .select("value")
    .eq("key", USAGES_FALLBACK_KEY)
    .maybeSingle();
  const val = setting?.value as { items?: RetainedEarningsUsage[] } | null;
  const items = Array.isArray(val?.items) ? val.items : [];
  return items
    .filter((u) => !brandId || u.brand_id === brandId)
    .sort((a, b) => (b.usage_date || "").localeCompare(a.usage_date || ""));
}

async function insertRetainedUsage(
  adminDb: SupabaseClient,
  row: RetainedEarningsUsage
): Promise<RetainedEarningsUsage> {
  const { data, error } = await adminDb
    .from("retained_earnings_usages")
    .insert(row)
    .select()
    .single();
  if (!error) return data as RetainedEarningsUsage;
  if (!isMissingTableError(error)) throw new Error(error.message);

  const existing = await listRetainedUsages(adminDb);
  const { error: upErr } = await adminDb.from("app_settings").upsert(
    {
      key: USAGES_FALLBACK_KEY,
      value: { items: [row, ...existing] },
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" }
  );
  if (upErr) throw new Error(upErr.message);
  return row;
}

export async function listReserveTransfers(
  adminDb: SupabaseClient,
  brandId?: string
): Promise<ReserveTransferRecord[]> {
  let q = adminDb.from("book_closing_reserve_transfers").select("*");
  if (brandId) q = q.eq("brand_id", brandId);
  const { data, error } = await q;
  if (!error) return (data ?? []) as ReserveTransferRecord[];
  if (!isMissingTableError(error)) throw new Error(error.message);

  const { data: setting } = await adminDb
    .from("app_settings")
    .select("value")
    .eq("key", TRANSFERS_FALLBACK_KEY)
    .maybeSingle();
  const val = setting?.value as { items?: ReserveTransferRecord[] } | null;
  const items = Array.isArray(val?.items) ? val.items : [];
  return items.filter((t) => !brandId || t.brand_id === brandId);
}

async function upsertReserveTransfer(
  adminDb: SupabaseClient,
  row: ReserveTransferRecord
): Promise<ReserveTransferRecord> {
  const { data, error } = await adminDb
    .from("book_closing_reserve_transfers")
    .upsert(row, { onConflict: "book_closing_id" })
    .select()
    .single();
  if (!error) return data as ReserveTransferRecord;
  if (!isMissingTableError(error)) throw new Error(error.message);

  const existing = await listReserveTransfers(adminDb);
  const next = [
    row,
    ...existing.filter((x) => x.book_closing_id !== row.book_closing_id),
  ];
  const { error: upErr } = await adminDb.from("app_settings").upsert(
    {
      key: TRANSFERS_FALLBACK_KEY,
      value: { items: next },
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" }
  );
  if (upErr) throw new Error(upErr.message);
  return row;
}

export async function getBrandEnvelopeBalances(
  adminDb: SupabaseClient,
  brandId: string
): Promise<BrandEnvelopeBalance> {
  const [{ data: brand }, { data: txnsData }, { data: closingsData }, accruals, usages, transfers] =
    await Promise.all([
      adminDb.from("brands").select("id, name").eq("id", brandId).maybeSingle(),
      adminDb.from("transactions").select("*").eq("brand_id", brandId).limit(5000),
      adminDb
        .from("book_closings")
        .select("*")
        .eq("brand_id", brandId)
        .order("cutoff_date", { ascending: false }),
      listDividendAccruals(adminDb, { brandId, status: "tercatat" }),
      listRetainedUsages(adminDb, brandId),
      listReserveTransfers(adminDb, brandId),
    ]);

  const txns = (txnsData ?? []) as TransactionRow[];
  const closings = (closingsData ?? []) as BookClosingRow[];
  const sum = summarize(txns);
  const totalBookCash = sum.net;

  const accByRecipient = accumulateDividendAccruals(accruals, { brandId });
  const dividendByRecipient = accByRecipient
    .filter((r) => r.tercatatAmount > 0)
    .map((r) => ({ recipientName: r.recipientName, amount: r.tercatatAmount }));
  const dividendReserve = accruals.reduce((s, a) => s + (Number(a.amount) || 0), 0);

  const accumulatedRetained = closings.reduce(
    (s, c) => s + Math.max(0, Number(c.retained_amount) || 0),
    0
  );
  const usedRetained = usages.reduce((s, u) => s + (Number(u.amount) || 0), 0);
  const retainedEarnings = Math.max(0, accumulatedRetained - usedRetained);

  const totalClosingMgmtFee = closings.reduce(
    (s, c) => s + Math.max(0, Number(c.management_fee_amount) || 0),
    0
  );
  const totalMgmtFeePaid = txns
    .filter(isManagementFeeTxn)
    .reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const unpaidManagementFee = Math.max(0, totalClosingMgmtFee - totalMgmtFeePaid);

  const totalReserves = dividendReserve + retainedEarnings;
  const operatingCash = totalBookCash - totalReserves;
  const isBreaching = operatingCash < 0;
  const breachAmount = isBreaching ? Math.abs(operatingCash) : 0;

  return {
    brandId,
    brandName: (brand as { name?: string } | null)?.name ?? "Brand",
    totalBookCash,
    envelopes: {
      operatingCash,
      dividendReserve,
      retainedEarnings,
      unpaidManagementFee,
    },
    dividendByRecipient,
    retainedDetails: {
      accumulated: accumulatedRetained,
      used: usedRetained,
      remaining: retainedEarnings,
      usages,
    },
    warning: {
      isBreaching,
      breachAmount,
      totalReserves,
      message: isBreaching
        ? `Kas Operasional minus! Pengeluaran telah memakai uang cadangan dividen/laba ditahan sebesar ${formatIDR(breachAmount)}.`
        : null,
    },
    reserveTransfers: transfers,
  };
}

export async function recordRetainedEarningsUsage(
  adminDb: SupabaseClient,
  params: {
    brandId: string;
    amount: number;
    date: string;
    reason: string;
    createdBy?: string | null;
    createdByName?: string | null;
  }
): Promise<{ usage: RetainedEarningsUsage; envelopeBalances: BrandEnvelopeBalance }> {
  const brandId = params.brandId.trim();
  const amount = Number(params.amount);
  const usageDate = params.date.trim();
  const reason = params.reason.trim();

  if (!brandId) throw new Error("brand_id wajib diisi.");
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Nominal pemakaian laba ditahan harus lebih besar dari 0.");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(usageDate)) {
    throw new Error("Tanggal pemakaian harus berformat YYYY-MM-DD.");
  }
  if (!reason) {
    throw new Error("Alasan pemakaian laba ditahan wajib diisi.");
  }

  const current = await getBrandEnvelopeBalances(adminDb, brandId);
  if (amount > current.retainedDetails.remaining) {
    throw new Error(
      `Nominal (${formatIDR(amount)}) melebihi sisa saldo Laba Ditahan (${formatIDR(current.retainedDetails.remaining)}).`
    );
  }

  const row: RetainedEarningsUsage = {
    id: crypto.randomUUID(),
    brand_id: brandId,
    amount,
    usage_date: usageDate,
    reason,
    created_by: params.createdBy ?? null,
    created_by_name: params.createdByName ?? null,
    created_at: new Date().toISOString(),
  };

  const usage = await insertRetainedUsage(adminDb, row);
  const envelopeBalances = await getBrandEnvelopeBalances(adminDb, brandId);
  return { usage, envelopeBalances };
}

export async function markReserveTransferred(
  adminDb: SupabaseClient,
  params: {
    bookClosingId: string;
    transferredByName?: string | null;
    notes?: string | null;
  }
): Promise<{ transfer: ReserveTransferRecord; bookClosing: BookClosingRow }> {
  const closingId = params.bookClosingId.trim();
  if (!closingId) throw new Error("book_closing_id wajib diisi.");

  const { data: closing, error } = await adminDb
    .from("book_closings")
    .select("*, brands(name)")
    .eq("id", closingId)
    .single();
  if (error || !closing) {
    throw new Error(error?.message || "Book closing tidak ditemukan.");
  }

  const nowIso = new Date().toISOString();
  const row: ReserveTransferRecord = {
    book_closing_id: closingId,
    brand_id: closing.brand_id,
    transferred: true,
    transferred_at: nowIso,
    transferred_by_name: params.transferredByName ?? "Admin",
    notes: params.notes?.trim() || null,
    created_at: nowIso,
  };

  const transfer = await upsertReserveTransfer(adminDb, row);
  return { transfer, bookClosing: closing as BookClosingRow };
}

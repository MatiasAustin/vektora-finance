import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  BookClosingFeeSnapshot,
  BookClosingRow,
  DividendAccrual,
  DividendAccrualStatus,
  FeeSplitRow,
} from "@/lib/types";
import { computeFeeSplit } from "@/lib/types";

const APP_SETTINGS_KEY = "dividend_accruals";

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

async function readFallbackAccruals(adminDb: SupabaseClient): Promise<DividendAccrual[]> {
  const { data } = await adminDb
    .from("app_settings")
    .select("value")
    .eq("key", APP_SETTINGS_KEY)
    .maybeSingle();
  const val = data?.value as { items?: DividendAccrual[] } | null;
  return Array.isArray(val?.items) ? val.items : [];
}

async function writeFallbackAccruals(adminDb: SupabaseClient, items: DividendAccrual[]): Promise<void> {
  const { error } = await adminDb.from("app_settings").upsert(
    {
      key: APP_SETTINGS_KEY,
      value: { items },
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" }
  );
  if (error) throw new Error(error.message);
}

export async function listDividendAccruals(
  adminDb: SupabaseClient,
  filter?: { brandId?: string; fiscalYear?: number; status?: DividendAccrualStatus }
): Promise<DividendAccrual[]> {
  let q = adminDb
    .from("dividend_accruals")
    .select("*, brands(name)")
    .order("cutoff_date", { ascending: false });
  if (filter?.brandId && filter.brandId !== "all") q = q.eq("brand_id", filter.brandId);
  if (filter?.fiscalYear) q = q.eq("fiscal_year", filter.fiscalYear);
  if (filter?.status) q = q.eq("status", filter.status);

  const { data, error } = await q;
  if (!error) {
    return (data ?? []) as DividendAccrual[];
  }
  if (!isMissingTableError(error)) {
    throw new Error(error.message);
  }

  const [{ data: brandsData }, allItems] = await Promise.all([
    adminDb.from("brands").select("id, name"),
    readFallbackAccruals(adminDb),
  ]);
  const brandNameMap = new Map<string, string>(
    (brandsData ?? []).map((b: { id: string; name: string }) => [b.id, b.name])
  );

  return allItems
    .filter((a) => {
      if (filter?.brandId && filter.brandId !== "all" && a.brand_id !== filter.brandId) return false;
      if (filter?.fiscalYear && a.fiscal_year !== filter.fiscalYear) return false;
      if (filter?.status && a.status !== filter.status) return false;
      return true;
    })
    .map((a) => ({
      ...a,
      brands: brandNameMap.has(a.brand_id) ? { name: brandNameMap.get(a.brand_id)! } : a.brands ?? null,
    }))
    .sort((a, b) => (b.cutoff_date || "").localeCompare(a.cutoff_date || ""));
}

export async function recordClosingDividendAccruals(
  adminDb: SupabaseClient,
  closing: BookClosingRow,
  split?: FeeSplitRow | null
): Promise<{ accruals: DividendAccrual[]; alreadyExists: boolean }> {
  const existingAll = await listDividendAccruals(adminDb, { brandId: closing.brand_id });
  const alreadyForClosing = existingAll.filter((a) => a.book_closing_id === closing.id);
  if (alreadyForClosing.length > 0) {
    return { accruals: alreadyForClosing, alreadyExists: true };
  }

  const snap = (closing.fee_split_snapshot || {}) as Partial<BookClosingFeeSnapshot>;
  let breakdown: {
    name: string;
    amount: number;
    pct: number;
    profile_id?: string | null;
    employee_id?: string | null;
  }[] = [];

  if (Array.isArray(snap.dividendBreakdown) && snap.dividendBreakdown.length > 0) {
    const splitRecipients = split?.dividend_recipients ?? [];
    breakdown = snap.dividendBreakdown.map((d) => {
      const matched = splitRecipients.find(
        (r) => r.name.trim().toLowerCase() === d.name.trim().toLowerCase()
      );
      return {
        name: d.name,
        amount: Number(d.amount) || 0,
        pct: Number(d.pct) || 0,
        profile_id: matched?.profile_id ?? null,
        employee_id: matched?.employee_id ?? null,
      };
    });
  } else if (split) {
    const fee = computeFeeSplit(Number(closing.operating_profit) || 0, split);
    breakdown = fee.dividendBreakdown;
  }

  const fiscalYear = Number(String(closing.cutoff_date || "").slice(0, 4)) || new Date().getFullYear();
  const nowIso = new Date().toISOString();
  const rowsToInsert: Omit<DividendAccrual, "brands">[] = breakdown
    .filter((d) => d.amount > 0)
    .map((d) => ({
      id: crypto.randomUUID(),
      brand_id: closing.brand_id,
      book_closing_id: closing.id,
      fiscal_year: fiscalYear,
      period: closing.period,
      start_date: closing.start_date ?? null,
      cutoff_date: closing.cutoff_date,
      recipient_name: d.name,
      profile_id: d.profile_id ?? null,
      employee_id: d.employee_id ?? null,
      pct_of_dividend: d.pct,
      amount: d.amount,
      status: "tercatat" as const,
      paid_at: null,
      payout_transaction_id: null,
      notes: null,
      created_at: nowIso,
    }));

  if (rowsToInsert.length === 0) {
    return { accruals: [], alreadyExists: false };
  }

  const { data: inserted, error } = await adminDb
    .from("dividend_accruals")
    .insert(rowsToInsert)
    .select("*, brands(name)");

  if (!error) {
    return { accruals: (inserted ?? []) as DividendAccrual[], alreadyExists: false };
  }
  if (!isMissingTableError(error)) {
    throw new Error(error.message);
  }

  const fallbackAll = await readFallbackAccruals(adminDb);
  await writeFallbackAccruals(adminDb, [...fallbackAll, ...rowsToInsert]);
  return { accruals: rowsToInsert, alreadyExists: false };
}

export async function deleteUnpaidAccrualsForClosing(
  adminDb: SupabaseClient,
  bookClosingId: string
): Promise<number> {
  const { data, error } = await adminDb
    .from("dividend_accruals")
    .delete()
    .eq("book_closing_id", bookClosingId)
    .eq("status", "tercatat")
    .select("id");

  if (!error) {
    return (data ?? []).length;
  }
  if (!isMissingTableError(error)) {
    throw new Error(error.message);
  }

  const fallbackAll = await readFallbackAccruals(adminDb);
  const kept = fallbackAll.filter(
    (a) => !(a.book_closing_id === bookClosingId && a.status === "tercatat")
  );
  const removedCount = fallbackAll.length - kept.length;
  if (removedCount > 0) {
    await writeFallbackAccruals(adminDb, kept);
  }
  return removedCount;
}

export async function disburseAnnualDividends(
  adminDb: SupabaseClient,
  params: {
    brandId: string;
    fiscalYear: number;
    disbursementDate?: string;
    paymentMethod?: string;
    notes?: string;
  }
): Promise<{
  transaction: Record<string, unknown>;
  disbursedCount: number;
  totalAmount: number;
  accruals: DividendAccrual[];
}> {
  const { brandId, fiscalYear } = params;
  const pending = await listDividendAccruals(adminDb, {
    brandId,
    fiscalYear,
    status: "tercatat",
  });

  const totalAmount = pending.reduce((s, a) => s + (Number(a.amount) || 0), 0);
  if (pending.length === 0 || totalAmount <= 0) {
    throw new Error(
      `Tidak ada accrual dividen berstatus "tercatat" untuk tahun buku ${fiscalYear} pada brand ini.`
    );
  }

  const todayJkt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta" }).format(new Date());
  const txnDate = params.disbursementDate?.trim() || todayJkt;
  const paidAtIso = `${txnDate}T12:00:00+07:00`;

  const perRecipient = new Map<string, number>();
  for (const a of pending) {
    perRecipient.set(a.recipient_name, (perRecipient.get(a.recipient_name) ?? 0) + (Number(a.amount) || 0));
  }
  const breakdownNote = Array.from(perRecipient.entries())
    .map(([name, amt]) => `${name}: Rp${amt.toLocaleString("id-ID")}`)
    .join("; ");
  const fullNotes = params.notes?.trim()
    ? `${breakdownNote} | ${params.notes.trim()}`
    : breakdownNote;

  const { data: txn, error: txnErr } = await adminDb
    .from("transactions")
    .insert({
      brand_id: brandId,
      kind: "expense",
      txn_date: txnDate,
      description: `Pencairan Dividen Tahunan ${fiscalYear}`,
      category: "Dividen",
      amount: totalAmount,
      payment_method: params.paymentMethod?.trim() || "Transfer",
      payment_status: "sudah_dibayar",
      ref: `DIV|${fiscalYear}|${brandId.slice(0, 8)}`,
      notes: fullNotes,
    })
    .select()
    .single();

  if (txnErr || !txn) {
    throw new Error(txnErr?.message || "Gagal membuat transaksi pengeluaran dividen.");
  }

  const ids = pending.map((a) => a.id);
  const { data: updatedRows, error: updErr } = await adminDb
    .from("dividend_accruals")
    .update({
      status: "cair",
      paid_at: paidAtIso,
      payout_transaction_id: txn.id,
    })
    .in("id", ids)
    .select("*, brands(name)");

  if (!updErr) {
    return {
      transaction: txn,
      disbursedCount: (updatedRows ?? []).length,
      totalAmount,
      accruals: (updatedRows ?? []) as DividendAccrual[],
    };
  }
  if (!isMissingTableError(updErr)) {
    throw new Error(updErr.message);
  }

  const fallbackAll = await readFallbackAccruals(adminDb);
  const idSet = new Set(ids);
  const updatedAccruals: DividendAccrual[] = [];
  const nextAll = fallbackAll.map((a) => {
    if (!idSet.has(a.id)) return a;
    const next: DividendAccrual = {
      ...a,
      status: "cair",
      paid_at: paidAtIso,
      payout_transaction_id: txn.id,
    };
    updatedAccruals.push(next);
    return next;
  });
  await writeFallbackAccruals(adminDb, nextAll);

  return {
    transaction: txn,
    disbursedCount: updatedAccruals.length,
    totalAmount,
    accruals: updatedAccruals,
  };
}

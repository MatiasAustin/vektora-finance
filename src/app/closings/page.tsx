"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabase, isSupabaseConfigured } from "@/lib/supabase";
import {
  computeFeeSplit,
  findClosedPeriodForDate,
  latestFeeSplitsByBrand,
  opexFromPayslips,
  managementFeeFromPayslips,
  summarize,
  type BookClosingFeeSnapshot,
  type BookClosingRow,
  type FeeSplitRow,
  type Payslip,
  type TransactionRow,
} from "@/lib/types";
import { formatDateID, formatIDR } from "@/lib/format";
import { AccessDenied, BrandSelect, Card, EmptySupabase, ReadOnlyNotice, StatCard } from "@/components/ui";
import { canEdit, canManageTeam, canViewOperations, useAuth } from "@/lib/auth";
import { useBrandsChannels } from "@/lib/useData";
import { toJakartaDateString } from "@/lib/whereisit";

function lastDayOfMonth(period: string): string {
  const [y, m] = period.split("-").map(Number);
  if (!y || !m) return toJakartaDateString();
  const d = new Date(y, m, 0);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export default function ClosingsPage() {
  const { user, profile, role, loading: authLoading } = useAuth();
  const editable = canEdit(role, profile);
  const isAdmin = canManageTeam(role);
  const { brands } = useBrandsChannels();

  const [closings, setClosings] = useState<BookClosingRow[]>([]);
  const [txns, setTxns] = useState<TransactionRow[]>([]);
  const [feeSplits, setFeeSplits] = useState<FeeSplitRow[]>([]);
  const [payslips, setPayslips] = useState<Payslip[]>([]);
  const [filterBrandId, setFilterBrandId] = useState("all");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [msgTone, setMsgTone] = useState<"info" | "error">("info");

  const defaultPeriod = toJakartaDateString().slice(0, 7);
  const [formBrandId, setFormBrandId] = useState("");
  const [formPeriod, setFormPeriod] = useState(defaultPeriod);
  const [formCutoff, setFormCutoff] = useState(() => lastDayOfMonth(defaultPeriod));
  const [formNotes, setFormNotes] = useState("");

  useEffect(() => {
    if (brands.length && !formBrandId) {
      setFormBrandId(brands[0].id);
    }
  }, [brands, formBrandId]);

  const load = useCallback(async () => {
    const sb = getSupabase();
    if (!sb) {
      setLoading(false);
      return;
    }
    const [c, t, f, p] = await Promise.all([
      sb.from("book_closings").select("*, brands(name)").order("period", { ascending: false }),
      sb.from("transactions").select("*").order("txn_date", { ascending: false }).limit(5000),
      sb.from("fee_splits").select("*").order("effective_from", { ascending: false }),
      sb
        .from("payslips")
        .select("*, employees(name, is_management, brand_id), payroll_periods(period, brand_id)")
        .limit(2000),
    ]);

    if (c.error && !c.error.message.includes("book_closings")) {
      setMsgTone("error");
      setMsg("Gagal memuat arsip tutup buku: " + c.error.message);
    }
    if (c.data) setClosings(c.data as BookClosingRow[]);
    if (t.data) setTxns(t.data as TransactionRow[]);
    if (f.data) setFeeSplits(latestFeeSplitsByBrand(f.data as FeeSplitRow[]));
    if (p.data) setPayslips(p.data as Payslip[]);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const alreadyClosed = useMemo(
    () => closings.find((c) => c.brand_id === formBrandId && c.period === formPeriod),
    [closings, formBrandId, formPeriod]
  );

  // Hitung preview snapshot untuk brand + periode + cut-off yang dipilih
  const preview = useMemo(() => {
    if (!formBrandId || !formPeriod) return null;
    const periodTxns = txns.filter(
      (t) =>
        t.brand_id === formBrandId &&
        t.txn_date.slice(0, 7) === formPeriod &&
        (!formCutoff || t.txn_date <= formCutoff)
    );
    const sum = summarize(periodTxns);
    const split = feeSplits.find((f) => f.brand_id === formBrandId);
    const fee = split ? computeFeeSplit(sum.operatingProfit, split) : null;

    const periodSlips = payslips.filter(
      (s) =>
        s.payroll_periods?.period === formPeriod &&
        (s.payroll_periods?.brand_id === formBrandId || s.employees?.brand_id === formBrandId)
    );
    const payrollTotal = opexFromPayslips(periodSlips) + managementFeeFromPayslips(periodSlips);

    const feeSnapshot: BookClosingFeeSnapshot = split && fee
      ? {
          dividend_pct: split.dividend_pct,
          management_fee_pct: split.management_fee_pct,
          retained_pct: split.retained_pct,
          dividendBreakdown: fee.dividendBreakdown.map((d) => ({
            name: d.name,
            amount: d.amount,
            pct: d.pct,
          })),
          feeBreakdown: fee.feeBreakdown.map((m) => ({
            name: m.name,
            amount: m.amount,
            pct: m.pct,
          })),
        }
      : {
          dividend_pct: 0,
          management_fee_pct: 0,
          retained_pct: 100,
          dividendBreakdown: [],
          feeBreakdown: [],
        };

    return {
      txnCount: periodTxns.length,
      sum,
      dividendAmount: fee?.dividend ?? 0,
      managementFeeAmount: fee?.managementFee ?? 0,
      retainedAmount: fee?.retained ?? sum.operatingProfit,
      payrollTotal,
      feeSnapshot,
    };
  }, [formBrandId, formPeriod, formCutoff, txns, feeSplits, payslips]);

  async function handleCloseBook(e: React.FormEvent) {
    e.preventDefault();
    if (!editable || !formBrandId || !formPeriod || !preview || alreadyClosed) return;
    const sb = getSupabase();
    if (!sb) return;

    const brandName = brands.find((b) => b.id === formBrandId)?.name ?? "Brand";
    if (
      !confirm(
        `Kunci & Tutup Buku periode ${formPeriod} (cut-off ${formatDateID(formCutoff)}) untuk ${brandName}?\n\nSetelah ditutup, transaksi pada periode ini tidak bisa diubah dan angka snapshot (fee, dividen, laba ditahan, kas) tetap terkunci walau ada income baru.`
      )
    ) {
      return;
    }

    setSaving(true);
    setMsg("");
    const { error } = await sb.from("book_closings").insert({
      brand_id: formBrandId,
      period: formPeriod,
      cutoff_date: formCutoff,
      income: preview.sum.income,
      expense: preview.sum.expense,
      debt_paid: preview.sum.debtPaid,
      fee_paid: preview.sum.feePaid,
      belum_reimburse: preview.sum.belumReimburse,
      operating_profit: preview.sum.operatingProfit,
      net_cash: preview.sum.net,
      dividend_amount: preview.dividendAmount,
      management_fee_amount: preview.managementFeeAmount,
      retained_amount: preview.retainedAmount,
      payroll_total: preview.payrollTotal,
      fee_split_snapshot: preview.feeSnapshot,
      notes: formNotes.trim() || null,
      closed_by: user?.id ?? null,
      closed_by_name: profile?.full_name ?? user?.email ?? "Admin",
    });
    setSaving(false);

    if (error) {
      setMsgTone("error");
      setMsg("Gagal tutup buku: " + error.message);
      return;
    }
    setFormNotes("");
    setMsgTone("info");
    setMsg(`Tutup buku periode ${formPeriod} untuk ${brandName} berhasil dikunci.`);
    load();
  }

  async function reopenPeriod(c: BookClosingRow) {
    if (!isAdmin) return;
    const sb = getSupabase();
    if (!sb) return;
    const brandName = c.brands?.name ?? "Brand";
    if (
      !confirm(
        `Buka kembali periode ${c.period} untuk ${brandName}?\n\nSnapshot tutup buku akan dihapus dan transaksi pada periode ini bisa diubah kembali.`
      )
    ) {
      return;
    }
    const { error } = await sb.from("book_closings").delete().eq("id", c.id);
    if (error) {
      setMsgTone("error");
      setMsg("Gagal membuka kembali periode: " + error.message);
      return;
    }
    setMsgTone("info");
    setMsg(`Periode ${c.period} (${brandName}) dibuka kembali.`);
    load();
  }

  const visibleClosings = useMemo(
    () => closings.filter((c) => filterBrandId === "all" || c.brand_id === filterBrandId),
    [closings, filterBrandId]
  );

  // Cek apakah ada contoh transaksi di formCutoff yang sudah terkunci
  const cutoffLockWarning = useMemo(
    () => findClosedPeriodForDate(closings, formBrandId, formCutoff),
    [closings, formBrandId, formCutoff]
  );

  if (!isSupabaseConfigured) return <EmptySupabase />;
  if (loading || authLoading) return <p className="text-blue-200/70">Memuat data tutup buku…</p>;
  if (!canViewOperations(role)) return <AccessDenied />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white sm:text-lg">Tutup Buku Bulanan (Period Closing)</h2>
          <p className="text-xs text-blue-200/75">
            Kunci periode akuntansi dan simpan snapshot permanen gaji/fee, dividen, laba ditahan, &amp; kas agar tidak
            berubah bila ada income baru.
          </p>
        </div>
        <BrandSelect brands={brands} value={filterBrandId} onChange={setFilterBrandId} />
      </div>

      {!editable && <ReadOnlyNotice role={role} />}

      {msg && (
        <Card
          className={
            msgTone === "error"
              ? "border-rose-400/30 bg-rose-950/40 p-4 text-rose-200"
              : "border-emerald-400/30 bg-emerald-950/40 p-4 text-emerald-200"
          }
        >
          <p className="text-xs font-semibold">{msg}</p>
        </Card>
      )}

      {/* Form Tutup Buku Baru */}
      {editable && (
        <Card className="p-4 sm:p-5">
          <h3 className="text-sm font-bold text-white">Buat Snapshot &amp; Kunci Periode Baru</h3>
          <form onSubmit={handleCloseBook} className="mt-3.5 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="text-xs text-blue-200/80">
                Brand
                <select
                  value={formBrandId}
                  onChange={(e) => setFormBrandId(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-xs text-white"
                  required
                >
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="text-xs text-blue-200/80">
                Periode (YYYY-MM)
                <input
                  type="month"
                  value={formPeriod}
                  onChange={(e) => {
                    const nextP = e.target.value;
                    setFormPeriod(nextP);
                    if (nextP) setFormCutoff(lastDayOfMonth(nextP));
                  }}
                  className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white"
                  required
                />
              </label>

              <label className="text-xs text-blue-200/80">
                Tanggal Cut-off
                <input
                  type="date"
                  value={formCutoff}
                  onChange={(e) => setFormCutoff(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white"
                  required
                />
              </label>

              <label className="text-xs text-blue-200/80">
                Catatan Tutup Buku
                <input
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="Mis. Tutup buku selesai, cocok mutasi bank"
                  className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white"
                />
              </label>
            </div>

            {alreadyClosed && (
              <div className="rounded-2xl border border-amber-400/30 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200">
                Periode <b>{alreadyClosed.period}</b> untuk brand ini sudah tutup buku (cut-off{" "}
                {formatDateID(alreadyClosed.cutoff_date)}).
              </div>
            )}

            {!alreadyClosed && cutoffLockWarning && (
              <div className="rounded-2xl border border-amber-400/30 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200">
                Tanggal cut-off masuk dalam periode yang sudah dikunci.
              </div>
            )}

            {preview && (
              <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-blue-200">
                    Preview Snapshot ({preview.txnCount} transaksi s.d. {formatDateID(formCutoff)})
                  </p>
                  <button
                    type="submit"
                    disabled={saving || Boolean(alreadyClosed)}
                    className="rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-lg shadow-emerald-600/25 hover:from-emerald-400 hover:to-emerald-500 disabled:opacity-50"
                  >
                    {saving ? "Mengunci…" : "Kunci & Tutup Buku Periode Ini"}
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <StatCard label="Income" value={formatIDR(preview.sum.income)} tone="positive" />
                  <StatCard label="OPEX Dibayar" value={formatIDR(preview.sum.expense)} tone="negative" />
                  <StatCard label="Laba Operasional" value={formatIDR(preview.sum.operatingProfit)} />
                  <StatCard label="Kas Bersih" value={formatIDR(preview.sum.net)} />
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                    <p className="text-[10px] text-blue-200/70">Dividen ({preview.feeSnapshot.dividend_pct}%)</p>
                    <p className="mt-0.5 font-bold text-white">{formatIDR(preview.dividendAmount)}</p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                    <p className="text-[10px] text-blue-200/70">
                      Mgmt Fee ({preview.feeSnapshot.management_fee_pct}%)
                    </p>
                    <p className="mt-0.5 font-bold text-white">{formatIDR(preview.managementFeeAmount)}</p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                    <p className="text-[10px] text-blue-200/70">
                      Laba Ditahan ({preview.feeSnapshot.retained_pct}%)
                    </p>
                    <p className="mt-0.5 font-bold text-white">{formatIDR(preview.retainedAmount)}</p>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                    <p className="text-[10px] text-blue-200/70">Total Slip Gaji Dibayar</p>
                    <p className="mt-0.5 font-bold text-white">{formatIDR(preview.payrollTotal)}</p>
                  </div>
                </div>
              </div>
            )}
          </form>
        </Card>
      )}

      {/* Arsip Tutup Buku */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-white">Arsip Periode Tutup Buku ({visibleClosings.length})</h3>
        {visibleClosings.length === 0 ? (
          <Card className="p-6 text-center text-xs text-slate-400">
            Belum ada periode yang ditutup buku.
          </Card>
        ) : (
          visibleClosings.map((c) => {
            const snap = (c.fee_split_snapshot || {}) as Partial<BookClosingFeeSnapshot>;
            return (
              <Card key={c.id} className="p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[10px] font-bold text-emerald-200 ring-1 ring-emerald-400/30">
                        🔒 Terkunci
                      </span>
                      <h4 className="text-sm font-bold text-white">
                        {c.brands?.name ?? "Brand"} · Periode {c.period}
                      </h4>
                      <span className="text-[11px] text-slate-400">Cut-off: {formatDateID(c.cutoff_date)}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">
                      Ditutup oleh {c.closed_by_name ?? "Admin"} pada {formatDateID(c.closed_at)}
                      {c.notes ? ` · "${c.notes}"` : ""}
                    </p>
                  </div>

                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => reopenPeriod(c)}
                      className="rounded-xl border border-rose-400/25 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/30"
                    >
                      Buka Kembali
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3">
                    <p className="text-[10px] uppercase text-blue-200/70">Income</p>
                    <p className="mt-1 text-sm font-bold text-emerald-300">{formatIDR(c.income)}</p>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3">
                    <p className="text-[10px] uppercase text-blue-200/70">OPEX + Hutang</p>
                    <p className="mt-1 text-sm font-bold text-rose-300">{formatIDR(c.expense + c.debt_paid)}</p>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3">
                    <p className="text-[10px] uppercase text-blue-200/70">Laba Operasional</p>
                    <p className="mt-1 text-sm font-bold text-white">{formatIDR(c.operating_profit)}</p>
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3">
                    <p className="text-[10px] uppercase text-blue-200/70">Kas Bersih</p>
                    <p className="mt-1 text-sm font-bold text-white">{formatIDR(c.net_cash)}</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 text-xs">
                  <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3">
                    <p className="font-semibold text-blue-200">
                      Dividen ({snap.dividend_pct ?? 0}%): {formatIDR(c.dividend_amount)}
                    </p>
                    {snap.dividendBreakdown?.map((d) => (
                      <p key={d.name} className="mt-1 text-[11px] text-slate-300">
                        {d.name} ({d.pct}%): {formatIDR(d.amount)}
                      </p>
                    ))}
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3">
                    <p className="font-semibold text-blue-200">
                      Mgmt Fee ({snap.management_fee_pct ?? 0}%): {formatIDR(c.management_fee_amount)}
                    </p>
                    {snap.feeBreakdown?.map((m) => (
                      <p key={m.name} className="mt-1 text-[11px] text-slate-300">
                        {m.name} ({m.pct}%): {formatIDR(m.amount)}
                      </p>
                    ))}
                  </div>
                  <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3">
                    <p className="font-semibold text-blue-200">
                      Laba Ditahan ({snap.retained_pct ?? 0}%): {formatIDR(c.retained_amount)}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-300">
                      Slip Gaji Dibayar: {formatIDR(c.payroll_total)}
                    </p>
                  </div>
                </div>
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}

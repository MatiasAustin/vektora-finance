"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabase, isSupabaseConfigured } from "@/lib/supabase";
import {
  computeFeeSplit,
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
import type { BrandEnvelopeBalance } from "@/lib/envelopes";
import { AccessDenied, BrandSelect, Card, EmptySupabase, ReadOnlyNotice, StatCard } from "@/components/ui";
import { canEdit, canManageTeam, canViewOperations, useAuth } from "@/lib/auth";
import { useBrandsChannels } from "@/lib/useData";
import { toJakartaDateString } from "@/lib/whereisit";

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(d.getTime())) return isoDate;
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function monthsBetween(startDate: string, endDate: string): Set<string> {
  const res = new Set<string>();
  if (!startDate || !endDate || startDate > endDate) return res;
  const cur = new Date(`${startDate.slice(0, 7)}-01T00:00:00`);
  const end = new Date(`${endDate.slice(0, 7)}-01T00:00:00`);
  while (cur <= end) {
    res.add(`${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}`);
    cur.setMonth(cur.getMonth() + 1);
  }
  return res;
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

  const today = toJakartaDateString();
  const [formBrandId, setFormBrandId] = useState("");
  const [formStartDate, setFormStartDate] = useState(() => `${today.slice(0, 7)}-01`);
  const [formCutoff, setFormCutoff] = useState(today);
  const [formLabel, setFormLabel] = useState("");
  const [formNotes, setFormNotes] = useState("");

  useEffect(() => {
    if (brands.length && !formBrandId) {
      setFormBrandId(brands[0].id);
    }
  }, [brands, formBrandId]);

  const [envelopesByBrand, setEnvelopesByBrand] = useState<BrandEnvelopeBalance[]>([]);
  const [transferringId, setTransferringId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const sb = getSupabase();
    if (!sb) {
      setLoading(false);
      return;
    }
    const [c, t, f, p, envRes] = await Promise.all([
      sb.from("book_closings").select("*, brands(name)").order("cutoff_date", { ascending: false }),
      sb.from("transactions").select("*").order("txn_date", { ascending: false }).limit(5000),
      sb.from("fee_splits").select("*").order("effective_from", { ascending: false }),
      sb
        .from("payslips")
        .select("*, employees(name, is_management, brand_id), payroll_periods(period, brand_id)")
        .limit(2000),
      fetch("/api/envelopes?brandId=all", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { envelopesByBrand: [] }))
        .catch(() => ({ envelopesByBrand: [] })),
    ]);

    if (c.error && !c.error.message.includes("book_closings")) {
      setMsgTone("error");
      setMsg("Gagal memuat arsip tutup buku: " + c.error.message);
    }
    if (c.data) setClosings(c.data as BookClosingRow[]);
    if (t.data) setTxns(t.data as TransactionRow[]);
    if (f.data) setFeeSplits(latestFeeSplitsByBrand(f.data as FeeSplitRow[]));
    if (p.data) setPayslips(p.data as Payslip[]);
    if (Array.isArray(envRes?.envelopesByBrand)) setEnvelopesByBrand(envRes.envelopesByBrand);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function markTransferred(bookClosingId: string) {
    if (!editable) return;
    setTransferringId(bookClosingId);
    try {
      const res = await fetch("/api/envelopes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "mark_transferred", bookClosingId }),
      });
      if (res.ok) {
        await load();
      } else {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        setMsgTone("error");
        setMsg(json.error || "Gagal menandai pisah uang.");
      }
    } finally {
      setTransferringId(null);
    }
  }

  // Jika brand dipilih & sudah pernah tutup buku sebelumnya, sarankan start_date = cutoff terakhir + 1 hari
  useEffect(() => {
    if (!formBrandId || !closings.length) return;
    const latestForBrand = closings
      .filter((c) => c.brand_id === formBrandId)
      .sort((a, b) => (b.cutoff_date > a.cutoff_date ? 1 : -1))[0];
    if (latestForBrand) {
      const nextStart = addDays(latestForBrand.cutoff_date, 1);
      setFormStartDate(nextStart);
    }
  }, [formBrandId, closings]);

  const overlappingClosing = useMemo(() => {
    if (!formBrandId || !formStartDate || !formCutoff || formStartDate > formCutoff) return undefined;
    return closings.find((c) => {
      if (c.brand_id !== formBrandId) return false;
      const cStart =
        c.start_date || (/^\d{4}-\d{2}$/.test(c.period) ? `${c.period}-01` : c.cutoff_date);
      return formStartDate <= c.cutoff_date && formCutoff >= cStart;
    });
  }, [closings, formBrandId, formStartDate, formCutoff]);

  const invalidRange = Boolean(formStartDate && formCutoff && formStartDate > formCutoff);

  const effectiveLabel = useMemo(() => {
    if (formLabel.trim()) return formLabel.trim();
    if (formStartDate && formCutoff) {
      return `${formatDateID(formStartDate)} – ${formatDateID(formCutoff)}`;
    }
    return "Tutup Buku";
  }, [formLabel, formStartDate, formCutoff]);

  // Hitung preview snapshot untuk brand + rentang tanggal [formStartDate, formCutoff]
  const preview = useMemo(() => {
    if (!formBrandId || !formStartDate || !formCutoff || formStartDate > formCutoff) return null;
    const periodTxns = txns.filter(
      (t) =>
        t.brand_id === formBrandId &&
        t.txn_date >= formStartDate &&
        t.txn_date <= formCutoff
    );
    const sum = summarize(periodTxns);
    const split = feeSplits.find((f) => f.brand_id === formBrandId);
    const fee = split ? computeFeeSplit(sum.operatingProfit, split) : null;

    const coveredMonths = monthsBetween(formStartDate, formCutoff);
    const periodSlips = payslips.filter(
      (s) =>
        s.payroll_periods?.period &&
        coveredMonths.has(s.payroll_periods.period) &&
        (s.payroll_periods?.brand_id === formBrandId || s.employees?.brand_id === formBrandId)
    );
    const payrollTotal = opexFromPayslips(periodSlips) + managementFeeFromPayslips(periodSlips);

    const feeSnapshot: BookClosingFeeSnapshot =
      split && fee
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
  }, [formBrandId, formStartDate, formCutoff, txns, feeSplits, payslips]);

  async function handleCloseBook(e: React.FormEvent) {
    e.preventDefault();
    if (!editable || !formBrandId || !preview || overlappingClosing || invalidRange) return;
    const sb = getSupabase();
    if (!sb) return;

    const brandName = brands.find((b) => b.id === formBrandId)?.name ?? "Brand";
    if (
      !confirm(
        `Kunci & Tutup Buku "${effectiveLabel}" (${formatDateID(formStartDate)} – ${formatDateID(
          formCutoff
        )}) untuk ${brandName}?\n\nSetelah ditutup, transaksi di rentang tanggal ini tidak bisa diubah dan angka snapshot (fee, dividen, laba ditahan, kas) tetap terkunci walau ada income baru.`
      )
    ) {
      return;
    }

    setSaving(true);
    setMsg("");
    const { data: inserted, error } = await sb
      .from("book_closings")
      .insert({
        brand_id: formBrandId,
        period: effectiveLabel,
        start_date: formStartDate,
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
      })
      .select()
      .single();

    if (error) {
      setSaving(false);
      setMsgTone("error");
      setMsg("Gagal tutup buku: " + error.message);
      return;
    }

    if (inserted?.id) {
      await fetch("/api/dividends/accruals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "record_closing", bookClosingId: inserted.id }),
      }).catch(() => null);
    }

    setSaving(false);
    setFormLabel("");
    setFormNotes("");
    setMsgTone("info");
    setMsg(`Tutup buku "${effectiveLabel}" untuk ${brandName} berhasil dikunci & accrual dividen dicatat.`);
    load();
  }

  async function reopenPeriod(c: BookClosingRow) {
    if (!isAdmin) return;
    const sb = getSupabase();
    if (!sb) return;
    const brandName = c.brands?.name ?? "Brand";
    if (
      !confirm(
        `Buka kembali tutup buku "${c.period}" untuk ${brandName}?\n\nSnapshot tutup buku akan dihapus dan transaksi pada rentang tanggal ini bisa diubah kembali.`
      )
    ) {
      return;
    }
    const { error } = await sb.from("book_closings").delete().eq("id", c.id);
    if (error) {
      setMsgTone("error");
      setMsg("Gagal membuka kembali tutup buku: " + error.message);
      return;
    }
    await fetch("/api/dividends/accruals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "delete_closing", bookClosingId: c.id }),
    }).catch(() => null);
    setMsgTone("info");
    setMsg(`Tutup buku "${c.period}" (${brandName}) dibuka kembali.`);
    load();
  }

  const visibleClosings = useMemo(
    () => closings.filter((c) => filterBrandId === "all" || c.brand_id === filterBrandId),
    [closings, filterBrandId]
  );

  if (!isSupabaseConfigured) return <EmptySupabase />;
  if (loading || authLoading) return <p className="text-blue-200/70">Memuat data tutup buku…</p>;
  if (!canViewOperations(role)) return <AccessDenied />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white sm:text-lg">Tutup Buku (Period Closing)</h2>
          <p className="text-xs text-blue-200/75">
            Tutup buku dengan rentang tanggal fleksibel (mis. akhir Oktober s.d. awal Desember) dan simpan snapshot
            permanen gaji/fee, dividen, laba ditahan, &amp; kas.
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

      {editable && (
        <Card className="p-4 sm:p-5">
          <h3 className="text-sm font-bold text-white">Buat Snapshot &amp; Kunci Tutup Buku</h3>
          <form onSubmit={handleCloseBook} className="mt-3.5 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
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
                Dari Tanggal
                <input
                  type="date"
                  value={formStartDate}
                  onChange={(e) => setFormStartDate(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white"
                  required
                />
              </label>

              <label className="text-xs text-blue-200/80">
                Sampai Tanggal (Cut-off)
                <input
                  type="date"
                  value={formCutoff}
                  onChange={(e) => setFormCutoff(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white"
                  required
                />
              </label>

              <label className="text-xs text-blue-200/80">
                Nama / Label Tutup Buku
                <input
                  value={formLabel}
                  onChange={(e) => setFormLabel(e.target.value)}
                  placeholder="Mis. Tutup Buku Nov–Des 2026"
                  className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white"
                />
              </label>

              <label className="text-xs text-blue-200/80">
                Catatan (opsional)
                <input
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="Cocok dengan mutasi bank"
                  className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white"
                />
              </label>
            </div>

            {invalidRange && (
              <div className="rounded-2xl border border-rose-400/30 bg-rose-950/40 px-3.5 py-2.5 text-xs text-rose-200">
                &quot;Dari Tanggal&quot; tidak boleh lebih besar daripada &quot;Sampai Tanggal (Cut-off)&quot;.
              </div>
            )}

            {overlappingClosing && (
              <div className="rounded-2xl border border-amber-400/30 bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-200">
                Rentang tanggal bertabrakan dengan tutup buku <b>{overlappingClosing.period}</b> (
                {formatDateID(
                  overlappingClosing.start_date ||
                    (/^\d{4}-\d{2}$/.test(overlappingClosing.period)
                      ? `${overlappingClosing.period}-01`
                      : overlappingClosing.cutoff_date)
                )}{" "}
                – {formatDateID(overlappingClosing.cutoff_date)}). Sesuaikan &quot;Dari Tanggal&quot; agar tidak
                tumpang tindih.
              </div>
            )}

            {preview && (
              <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-blue-200">
                    Preview Snapshot ({preview.txnCount} transaksi · {formatDateID(formStartDate)} –{" "}
                    {formatDateID(formCutoff)})
                  </p>
                  <button
                    type="submit"
                    disabled={saving || Boolean(overlappingClosing) || invalidRange}
                    className="rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-lg shadow-emerald-600/25 hover:from-emerald-400 hover:to-emerald-500 disabled:opacity-50"
                  >
                    {saving ? "Mengunci…" : "Kunci & Tutup Buku"}
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <StatCard label="Income" value={formatIDR(preview.sum.income)} tone="positive" />
                  <StatCard label="OPEX Dibayar" value={formatIDR(preview.sum.expense)} tone="negative" />
                  <StatCard label="Laba Operasional" value={formatIDR(preview.sum.operatingProfit)} />
                  <StatCard label="Kas Bersih" value={formatIDR(preview.sum.net)} />
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-xs sm:grid-cols-4">
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] p-2.5">
                    <p className="text-[10px] text-blue-200/70">Dividen Tercatat ({preview.feeSnapshot.dividend_pct}%) · Cair Tahunan</p>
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

      <div className="space-y-3">
        <h3 className="text-sm font-bold text-white">Arsip Tutup Buku ({visibleClosings.length})</h3>
        {visibleClosings.length === 0 ? (
          <Card className="p-6 text-center text-xs text-slate-400">
            Belum ada periode yang ditutup buku.
          </Card>
        ) : (
          visibleClosings.map((c) => {
            const snap = (c.fee_split_snapshot || {}) as Partial<BookClosingFeeSnapshot>;
            const start =
              c.start_date || (/^\d{4}-\d{2}$/.test(c.period) ? `${c.period}-01` : c.cutoff_date);
            return (
              <Card key={c.id} className="space-y-3 p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-[10px] font-bold text-emerald-200 ring-1 ring-emerald-400/30">
                        🔒 Terkunci
                      </span>
                      <h4 className="text-sm font-bold text-white">
                        {c.brands?.name ?? "Brand"} · {c.period}
                      </h4>
                      <span className="text-[11px] text-slate-300">
                        ({formatDateID(start)} – {formatDateID(c.cutoff_date)})
                      </span>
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

                <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
                  <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3">
                    <p className="font-semibold text-blue-200">
                      Dividen Tercatat ({snap.dividend_pct ?? 0}%) · Cair Tahunan: {formatIDR(c.dividend_amount)}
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

                {(c.dividend_amount > 0 || c.retained_amount > 0) && (() => {
                  const brandEnv = envelopesByBrand.find((e) => e.brandId === c.brand_id);
                  const transfer = brandEnv?.reserveTransfers.find((t) => t.book_closing_id === c.id);
                  const isDone = Boolean(transfer?.transferred);
                  return (
                    <div
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3 text-xs ${
                        isDone
                          ? "border-emerald-400/25 bg-emerald-500/10"
                          : "border-amber-400/30 bg-amber-500/10"
                      }`}
                    >
                      <div className="space-y-0.5">
                        <p className="font-bold text-white">
                          {isDone ? "✓ Pisah Uang ke Pocket Selesai" : "Checklist Pisah Uang ke Pocket bluGether"}
                        </p>
                        <p className="text-[11px] text-slate-200">
                          Pindah ke <b>PT VTN Deviden</b>: <b>{formatIDR(c.dividend_amount)}</b>
                          {brandEnv ? ` (Target saldo pocket: ${formatIDR(brandEnv.envelopes.dividendReserve)})` : ""}
                          {" · "}
                          Pindah ke <b>Profit Ditahan</b>: <b>{formatIDR(c.retained_amount)}</b>
                          {brandEnv ? ` (Target saldo pocket: ${formatIDR(brandEnv.envelopes.retainedEarnings)})` : ""}
                        </p>
                        {isDone && transfer?.transferred_at && (
                          <p className="text-[10px] text-emerald-200/80">
                            Ditandai sudah dipindah oleh {transfer.transferred_by_name ?? "Admin"} pada{" "}
                            {formatDateID(transfer.transferred_at)}
                          </p>
                        )}
                      </div>
                      {editable && !isDone && (
                        <button
                          type="button"
                          disabled={transferringId === c.id}
                          onClick={() => markTransferred(c.id)}
                          className="rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white shadow shadow-emerald-600/25 hover:bg-emerald-500 disabled:opacity-50"
                        >
                          {transferringId === c.id ? "Menyimpan…" : "Sudah dipindah"}
                        </button>
                      )}
                    </div>
                  );
                })()}
              </Card>
            );
          })
        )}
      </div>
    </div>
  );
}

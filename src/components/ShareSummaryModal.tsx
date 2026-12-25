"use client";

import { useEffect, useMemo, useState } from "react";
import {
  accumulateDividendAccruals,
  aggregateFeeSplitByPerson,
  computeFeeSplit,
  latestFeeSplitsByBrand,
  summarize,
} from "@/lib/types";
import type {
  AssetRow,
  Brand,
  DividendAccrual,
  FeeSplitRow,
  LiabilityRow,
  Profile,
  TransactionRow,
} from "@/lib/types";
import { formatDateID, formatIDR } from "@/lib/format";

interface ShareSummaryModalProps {
  open: boolean;
  onClose: () => void;
  brands: Brand[];
  txns: TransactionRow[];
  assets: AssetRow[];
  liabilities: LiabilityRow[];
  feeSplits: FeeSplitRow[];
  profiles?: Profile[];
  initialBrandId: string;
}

type PeriodMode = "all" | "custom";

function toISODate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getMonthRange(offsetMonths: number): { from: string; to: string } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() + offsetMonths, 1);
  const end =
    offsetMonths === 0
      ? now
      : new Date(now.getFullYear(), now.getMonth() + offsetMonths + 1, 0);
  return { from: toISODate(start), to: toISODate(end) };
}

export function ShareSummaryModal({
  open,
  onClose,
  brands,
  txns,
  assets,
  liabilities,
  feeSplits,
  profiles = [],
  initialBrandId,
}: ShareSummaryModalProps) {
  const [brandId, setBrandId] = useState(initialBrandId);
  const [periodMode, setPeriodMode] = useState<PeriodMode>("all");
  const [fromDate, setFromDate] = useState(() => getMonthRange(0).from);
  const [toDate, setToDate] = useState(() => toISODate(new Date()));
  const [includeAssetsDebt, setIncludeAssetsDebt] = useState(true);
  const [includeFeeSplit, setIncludeFeeSplit] = useState(true);
  const [note, setNote] = useState("");
  const [customText, setCustomText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [dividendAccruals, setDividendAccruals] = useState<DividendAccrual[]>([]);

  const profileById = useMemo(() => {
    const m = new Map<string, Profile>();
    for (const p of profiles) m.set(p.id, p);
    return m;
  }, [profiles]);

  useEffect(() => {
    if (open) {
      setBrandId(initialBrandId);
      setCustomText(null);
      setCopied(false);
      fetch("/api/dividends/accruals", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { accruals: [] }))
        .then((d) => setDividendAccruals(Array.isArray(d.accruals) ? d.accruals : []))
        .catch(() => setDividendAccruals([]));
    }
  }, [open, initialBrandId]);

  const scopedTxns = useMemo(() => {
    return txns.filter((t) => {
      if (brandId !== "all" && t.brand_id !== brandId) return false;
      if (periodMode === "custom") {
        if (fromDate && t.txn_date < fromDate) return false;
        if (toDate && t.txn_date > toDate) return false;
      }
      return true;
    });
  }, [txns, brandId, periodMode, fromDate, toDate]);

  const generatedText = useMemo(() => {
    function recipientLabel(name: string, profileId?: string | null): string {
      if (!profileId) return name;
      const p = profileById.get(profileId);
      const person = p ? p.full_name ?? p.email ?? "" : "";
      if (!person) return name;
      if (name.toLowerCase().includes(person.toLowerCase().split(" ")[0])) return name;
      return `${name} — ${person}`;
    }

    const todayStr = formatDateID(toISODate(new Date()));
    const activeBrand = brands.find((b) => b.id === brandId);
    const scopeLabel = activeBrand ? activeBrand.name : "Semua Brand (PT Vektora)";
    const periodLabel =
      periodMode === "all"
        ? `Kumulatif s/d ${todayStr}`
        : `${fromDate ? formatDateID(fromDate) : "Awal"} s/d ${toDate ? formatDateID(toDate) : todayStr}`;

    const sum = summarize(scopedTxns);
    const belumCount = scopedTxns.filter(
      (t) => t.kind === "expense" && t.payment_status === "belum_reimburse"
    ).length;

    const lines: string[] = [
      "*RINGKASAN TUTUP BUKU — PT VEKTORA*",
      `Brand: ${scopeLabel}`,
      `Periode: ${periodLabel}`,
      `Tanggal Rekap: ${todayStr}`,
      "",
      "*Arus Kas & Laba (NP)*",
      `• Pemasukan (Income): ${formatIDR(sum.income)}`,
      `• Pengeluaran OPEX: ${formatIDR(sum.expense)}`,
    ];

    if (sum.debtPaid > 0) {
      lines.push(`• Bayar Hutang / Cicilan: ${formatIDR(sum.debtPaid)}`);
    }

    if (sum.feePaid > 0) {
      lines.push(`• *Laba Bersih (NP): ${formatIDR(sum.operatingProfit)}*`);
      lines.push(`• Fee / Dividen Dibayar: ${formatIDR(sum.feePaid)}`);
      lines.push(`• *Sisa Saldo Kas: ${formatIDR(sum.net)}*`);
    } else {
      lines.push(`• *Saldo Bersih / NP: ${formatIDR(sum.net)}*`);
    }

    if (sum.belumReimburse > 0) {
      lines.push(
        `• Antrean Belum Reimburse: ${formatIDR(sum.belumReimburse)} (${belumCount} transaksi, belum kurangi saldo)`
      );
    }

    // Rincian per brand saat Semua Brand dipilih
    if (brandId === "all" && brands.length > 0) {
      lines.push("", "*Rincian Per Brand*");
      for (const b of brands) {
        const bTxns = scopedTxns.filter((t) => t.brand_id === b.id);
        const bSum = summarize(bTxns);
        const parts = [`In ${formatIDR(bSum.income)}`, `OPEX ${formatIDR(bSum.expense)}`];
        if (bSum.debtPaid > 0) parts.push(`Hutang ${formatIDR(bSum.debtPaid)}`);
        if (bSum.feePaid > 0) parts.push(`Fee Dibayar ${formatIDR(bSum.feePaid)}`);
        lines.push(`• *${b.name}*: Saldo *${formatIDR(bSum.net)}* (${parts.join(" · ")})`);
      }
    }

    if (includeAssetsDebt) {
      const totalAssets = assets
        .filter((a) => brandId === "all" || a.brand_id === brandId)
        .reduce((s, a) => s + a.total_price, 0);
      const companyDebt = liabilities
        .filter((l) => l.paid_by === "company" && (brandId === "all" || l.brand_id === brandId))
        .reduce((s, l) => s + l.remaining_amount, 0);
      lines.push(
        "",
        "*Posisi Aset & Kewajiban*",
        `• Total Nilai Aset: ${formatIDR(totalAssets)}`,
        `• Sisa Hutang Perusahaan: ${formatIDR(companyDebt)}`
      );
    }

    if (includeFeeSplit) {
      const uniqueSplits = latestFeeSplitsByBrand(feeSplits);
      const targetSplits =
        brandId === "all"
          ? uniqueSplits
          : uniqueSplits.filter((f) => f.brand_id === brandId);
      if (targetSplits.length > 0) {
        lines.push("", "*Detail Pembagian Dividen & Management Fee*");
        const aggItems: { brandName: string; netProfit: number; split: FeeSplitRow }[] = [];
        for (const sp of targetSplits) {
          const bName = brands.find((b) => b.id === sp.brand_id)?.name ?? sp.brands?.name ?? "Brand";
          const bNet = summarize(scopedTxns.filter((t) => t.brand_id === sp.brand_id)).operatingProfit;
          aggItems.push({ brandName: bName, netProfit: bNet, split: sp });
          const fee = computeFeeSplit(bNet, sp);
          if (bNet <= 0) {
            lines.push(`• *${bName}* (NP ${formatIDR(bNet)}): Distribusi Rp0 (laba ≤ Rp0)`);
          } else {
            lines.push(
              `• *${bName}* (NP ${formatIDR(bNet)} · Skema ${sp.dividend_pct}/${sp.management_fee_pct}/${sp.retained_pct}):`
            );
            lines.push(`  _Dividen tercatat periode ini (cair tahunan, ${sp.dividend_pct}% = ${formatIDR(fee.dividend)}):_`);
            if (fee.dividendBreakdown.length > 0) {
              for (const r of fee.dividendBreakdown) {
                lines.push(`    - ${recipientLabel(r.name, r.profile_id)} (${r.pct}%): ${formatIDR(r.amount)}`);
              }
            }
            lines.push(`  _Management Fee (${sp.management_fee_pct}% = ${formatIDR(fee.managementFee)}):_`);
            if (fee.feeBreakdown.length > 0) {
              for (const r of fee.feeBreakdown) {
                lines.push(`    - ${recipientLabel(r.name, r.profile_id)} (${r.pct}%): ${formatIDR(r.amount)}`);
              }
            }
            lines.push(`  _Laba Ditahan (${sp.retained_pct}%):_ ${formatIDR(fee.retained)}`);
          }
        }

        const perPerson = aggregateFeeSplitByPerson(aggItems, profiles, {
          includeDividendInTotal: false,
        }).filter((p) => p.managementFeeTotal > 0);
        if (perPerson.length > 0) {
          lines.push("", "*Total Diterima Per Orang*");
          for (const p of perPerson) {
            const feeRoles = p.roles.filter((r) => r.kind === "management_fee");
            const roleNote = feeRoles.length > 1 ? ` [${feeRoles.length} peran]` : "";
            lines.push(
              `• *${p.displayName}*: *${formatIDR(p.managementFeeTotal)}* (Mgmt Fee ${formatIDR(p.managementFeeTotal)}${roleNote})`
            );
          }
        }

        const fiscalYear =
          periodMode === "custom" && toDate ? Number(toDate.slice(0, 4)) : new Date().getFullYear();
        const yearAccumulation = accumulateDividendAccruals(dividendAccruals, {
          brandId,
          fiscalYear,
        }).filter((a) => a.tercatatAmount > 0);
        if (yearAccumulation.length > 0) {
          const totalTercatat = yearAccumulation.reduce((s, a) => s + a.tercatatAmount, 0);
          lines.push(
            "",
            `*Akumulasi Dividen ${fiscalYear} Tercatat (Belum Cair):* ${formatIDR(totalTercatat)}`
          );
          for (const a of yearAccumulation) {
            lines.push(`• ${a.recipientName}: ${formatIDR(a.tercatatAmount)}`);
          }
        }
      }
    }

    if (note.trim()) {
      lines.push("", `*Catatan:* ${note.trim()}`);
    }

    lines.push("", "_Direkap melalui Vektora Finance_");
    return lines.join("\n");
  }, [brands, brandId, periodMode, fromDate, toDate, scopedTxns, assets, liabilities, feeSplits, profiles, profileById, dividendAccruals, includeAssetsDebt, includeFeeSplit, note]);

  if (!open) return null;

  const finalText = customText ?? generatedText;
  const waUrl = `https://wa.me/?text=${encodeURIComponent(finalText)}`;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(finalText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      // Fallback jika clipboard API dibatasi browser
      setCopied(false);
    }
  }

  function applyPreset(preset: "all" | "this_month" | "last_month") {
    setCustomText(null);
    if (preset === "all") {
      setPeriodMode("all");
    } else if (preset === "this_month") {
      const r = getMonthRange(0);
      setFromDate(r.from);
      setToDate(r.to);
      setPeriodMode("custom");
    } else {
      const r = getMonthRange(-1);
      setFromDate(r.from);
      setToDate(r.to);
      setPeriodMode("custom");
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="finora-surface max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-3xl p-5 text-slate-100 sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
          <div>
            <h3 className="text-base font-bold text-white sm:text-lg">
              Share Ringkasan Tutup Buku ke WhatsApp
            </h3>
            <p className="mt-0.5 text-xs text-blue-200/75">
              Pilih rentang tanggal sesuai jadwal rekap tim keuangan, cek pratinjau, lalu kirim ke grup WhatsApp.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-white hover:bg-white/20"
          >
            ✕ Tutup
          </button>
        </div>

        {/* Filter Scope & Periode */}
        <div className="mt-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs text-blue-200/80">
              Brand
              <select
                value={brandId}
                onChange={(e) => {
                  setBrandId(e.target.value);
                  setCustomText(null);
                }}
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
              >
                <option value="all">Semua Brand (PT Vektora)</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="block text-xs text-blue-200/80">
              <span>Preset Periode Rekap</span>
              <div className="mt-1 flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => applyPreset("all")}
                  className={`rounded-xl px-2.5 py-2 text-xs font-semibold transition ${
                    periodMode === "all"
                      ? "bg-blue-600 text-white"
                      : "border border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
                  }`}
                >
                  Semua Data
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset("this_month")}
                  className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-2 text-xs font-semibold text-slate-300 transition hover:bg-white/10"
                >
                  Bulan Ini
                </button>
                <button
                  type="button"
                  onClick={() => applyPreset("last_month")}
                  className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-2 text-xs font-semibold text-slate-300 transition hover:bg-white/10"
                >
                  Bulan Lalu
                </button>
              </div>
            </div>
          </div>

          {/* Rentang tanggal fleksibel untuk tutup buku kapan saja */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs text-blue-200/80">
              Dari Tanggal (opsional, pilih untuk filter periode)
              <input
                type="date"
                value={periodMode === "custom" ? fromDate : ""}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setPeriodMode("custom");
                  setCustomText(null);
                }}
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs text-blue-200/80">
              Sampai Tanggal (Cut-off Tutup Buku)
              <input
                type="date"
                value={periodMode === "custom" ? toDate : ""}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setPeriodMode("custom");
                  setCustomText(null);
                }}
                className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
              />
            </label>
          </div>

          {/* Opsi bagian yang disertakan */}
          <div className="flex flex-wrap items-center gap-4 text-xs text-slate-200">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={includeAssetsDebt}
                onChange={(e) => {
                  setIncludeAssetsDebt(e.target.checked);
                  setCustomText(null);
                }}
                className="h-4 w-4 rounded accent-emerald-500"
              />
              Sertakan Aset &amp; Sisa Hutang
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={includeFeeSplit}
                onChange={(e) => {
                  setIncludeFeeSplit(e.target.checked);
                  setCustomText(null);
                }}
                className="h-4 w-4 rounded accent-emerald-500"
              />
              Sertakan Estimasi Fee Split &amp; Dividen
            </label>
            <span className="ml-auto text-[11px] text-blue-200/70">
              {scopedTxns.length} transaksi masuk periode ini
            </span>
          </div>

          <label className="block text-xs text-blue-200/80">
            Catatan Tutup Buku (opsional)
            <input
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setCustomText(null);
              }}
              placeholder="Mis. Tutup buku selesai, sudah cocok dengan mutasi BCA"
              className="mt-1 w-full rounded-xl border px-3 py-2 text-sm"
            />
          </label>

          {/* Pratinjau & Edit Teks WhatsApp */}
          <div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-blue-200/90">
                Pratinjau Pesan WhatsApp (bisa diedit langsung)
              </span>
              {customText !== null && (
                <button
                  type="button"
                  onClick={() => setCustomText(null)}
                  className="text-[11px] font-semibold text-blue-300 hover:text-white hover:underline"
                >
                  ↻ Reset ke teks otomatis
                </button>
              )}
            </div>
            <textarea
              value={finalText}
              onChange={(e) => setCustomText(e.target.value)}
              rows={13}
              className="mt-1.5 w-full rounded-2xl border border-white/15 bg-black/40 p-3 font-mono text-xs leading-relaxed text-slate-100 focus:border-emerald-400/50 focus:outline-none"
            />
          </div>

          {/* Tombol Aksi */}
          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-white/20"
            >
              {copied ? "✓ Teks Tersalin!" : "Salin Teks"}
            </button>
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-lg shadow-emerald-600/30 transition hover:bg-emerald-500"
            >
              Kirim ke WhatsApp ↗
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

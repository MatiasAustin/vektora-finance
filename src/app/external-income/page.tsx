"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getSupabase, isSupabaseConfigured } from "@/lib/supabase";
import { formatDateID, formatIDR } from "@/lib/format";
import { AccessDenied, Card, StatCard } from "@/components/ui";
import { canEdit, canViewOperations, useAuth } from "@/lib/auth";
import { useBrandsChannels } from "@/lib/useData";
import { findClosedPeriodForDate, type BookClosingRow } from "@/lib/types";
import {
  WhereIsItConfigModal,
  type SafeWhereIsItConfigClient,
} from "@/components/WhereIsItConfigModal";
import {
  extractJakartaDate,
  normalizeBreakdown,
  toJakartaDateString,
  whereIsItSyncTag,
  type NormalizedBreakdownRow,
  type WhereIsItIncomeResponse,
  type WhereIsItSource,
  type WhereIsItStatus,
  type WhereIsItTransaction,
} from "@/lib/whereisit";

function BreakdownCard({
  title,
  rows,
  emptyText = "Belum ada data breakdown.",
}: {
  title: string;
  rows: NormalizedBreakdownRow[];
  emptyText?: string;
}) {
  return (
    <Card className="p-4 sm:p-5">
      <h3 className="text-sm font-bold text-white">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-2.5 text-xs text-slate-400">{emptyText}</p>
      ) : (
        <div className="mt-3 max-h-64 space-y-2 overflow-y-auto pr-1">
          {rows.map((r) => (
            <div
              key={r.label}
              className="flex items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] px-3 py-2 text-xs"
            >
              <div className="min-w-0">
                <p className="truncate font-semibold text-white">{r.label}</p>
                <p className="text-[10px] text-slate-400">
                  {r.count > 0 ? `${r.count} trx` : ""}
                  {r.units > 0 ? `${r.count > 0 ? " · " : ""}${r.units} unit` : ""}
                  {r.fee > 0 ? `${r.count > 0 || r.units > 0 ? " · " : ""}Fee ${formatIDR(r.fee)}` : ""}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="font-bold text-emerald-300">{formatIDR(r.net)}</p>
                {r.gross !== r.net && r.gross > 0 && (
                  <p className="text-[10px] text-slate-400">Gross {formatIDR(r.gross)}</p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function getMonthStartJakarta(): string {
  const today = toJakartaDateString();
  return `${today.slice(0, 7)}-01`;
}

function getDaysAgoJakarta(days: number): string {
  const d = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return toJakartaDateString(d);
}

export default function ExternalIncomePage() {
  const { role, profile, loading: authLoading } = useAuth();
  const editable = canEdit(role, profile);
  const { brands } = useBrandsChannels();

  const [selectedBrandId, setSelectedBrandId] = useState<string>("");
  const [startDate, setStartDate] = useState<string>(() => getMonthStartJakarta());
  const [endDate, setEndDate] = useState<string>(() => toJakartaDateString());
  const [source, setSource] = useState<WhereIsItSource>("all");
  const [status, setStatus] = useState<WhereIsItStatus>("paid");
  const [limit, setLimit] = useState<number>(200);
  const [offset, setOffset] = useState<number>(0);
  const [search, setSearch] = useState<string>("");

  const [data, setData] = useState<WhereIsItIncomeResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [syncingMayar, setSyncingMayar] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const [notConfigured, setNotConfigured] = useState<boolean>(false);
  const [notice, setNotice] = useState<string>("");
  const [configOpen, setConfigOpen] = useState<boolean>(false);
  const [integrationStatus, setIntegrationStatus] = useState<SafeWhereIsItConfigClient | null>(null);

  const [importAmountMode, setImportAmountMode] = useState<"net" | "paid">("net");
  const [importedTags, setImportedTags] = useState<Set<string>>(new Set());
  const [closings, setClosings] = useState<BookClosingRow[]>([]);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [bulkImporting, setBulkImporting] = useState<boolean>(false);

  // Pilih brand pertama (prioritas WhereIsIt bila ada) saat daftar brand dimuat
  useEffect(() => {
    if (!brands.length || selectedBrandId) return;
    const preferred =
      brands.find((b) => b.slug?.toLowerCase() === "whereisit") ||
      brands.find((b) => b.name.toLowerCase().includes("whereisit")) ||
      brands[0];
    if (preferred) setSelectedBrandId(preferred.id);
  }, [brands, selectedBrandId]);

  const activeBrand = useMemo(
    () => brands.find((b) => b.id === selectedBrandId) ?? null,
    [brands, selectedBrandId]
  );

  const loadImportedTags = useCallback(async (brandId: string) => {
    if (!isSupabaseConfigured || !brandId) return;
    const sb = getSupabase();
    if (!sb) return;
    const [{ data: txns }, { data: closedRows }] = await Promise.all([
      sb
        .from("transactions")
        .select("ref, notes")
        .eq("brand_id", brandId)
        .eq("kind", "income")
        .limit(2000),
      sb.from("book_closings").select("*").eq("brand_id", brandId),
    ]);

    if (closedRows) setClosings(closedRows as BookClosingRow[]);
    if (!txns) return;
    const tags = new Set<string>();
    for (const row of txns as { ref: string | null; notes: string | null }[]) {
      if (row.ref) tags.add(`ref:${row.ref}`);
      const match = row.notes?.match(/whereisit_id:([^\s|]+)/);
      if (match?.[1]) tags.add(whereIsItSyncTag(match[1]));
    }
    setImportedTags(tags);
  }, []);

  useEffect(() => {
    if (selectedBrandId) loadImportedTags(selectedBrandId);
  }, [selectedBrandId, loadImportedTags]);

  const loadIntegrationStatus = useCallback(async (brandId: string) => {
    if (!brandId) return;
    try {
      const res = await fetch(
        `/api/integrations/external-income?brandId=${encodeURIComponent(brandId)}`,
        { cache: "no-store" }
      );
      const json = await res.json();
      if (res.ok) {
        const cfg = json as SafeWhereIsItConfigClient;
        setIntegrationStatus(cfg);
        if (cfg.dbError) {
          setError(`Gagal membaca konfigurasi dari database: ${cfg.dbError}`);
        }
      } else {
        setError(json?.error || `Gagal memeriksa status integrasi (HTTP ${res.status})`);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchIncome = useCallback(
    async (opts?: { syncMayar?: boolean; nextOffset?: number }) => {
      if (!selectedBrandId) return;
      const useSync = opts?.syncMayar === true;
      const effectiveOffset = opts?.nextOffset ?? offset;

      if (useSync) setSyncingMayar(true);
      else setLoading(true);
      setError("");
      setNotConfigured(false);

      try {
        const params = new URLSearchParams();
        params.set("brandId", selectedBrandId);
        if (startDate) params.set("startDate", startDate);
        if (endDate) params.set("endDate", endDate);
        params.set("source", source);
        params.set("status", status);
        params.set("limit", String(limit));
        params.set("offset", String(effectiveOffset));
        if (useSync) params.set("syncMayar", "true");

        const res = await fetch(`/api/external-income?${params.toString()}`, {
          method: "GET",
          cache: "no-store",
        });
        const json = await res.json();
        if (!res.ok) {
          if (json?.code === "NOT_CONFIGURED") setNotConfigured(true);
          setError(json?.error || `Gagal memuat data (HTTP ${res.status})`);
          setData(null);
        } else {
          setData(json as WhereIsItIncomeResponse);
          if (useSync) {
            setNotice("Sinkronisasi status pending selesai dan data terbaru telah dimuat.");
          }
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Terjadi kesalahan jaringan.");
        setData(null);
      } finally {
        setLoading(false);
        setSyncingMayar(false);
      }
    },
    [selectedBrandId, startDate, endDate, source, status, limit, offset]
  );

  useEffect(() => {
    if (!authLoading && canViewOperations(role) && selectedBrandId) {
      loadIntegrationStatus(selectedBrandId);
      fetchIncome();
    }
  }, [authLoading, role, selectedBrandId, loadIntegrationStatus, fetchIncome]);

  function isAlreadyImported(tx: WhereIsItTransaction): boolean {
    if (importedTags.has(whereIsItSyncTag(tx.id))) return true;
    if (tx.orderNumber && importedTags.has(`ref:${tx.orderNumber}`)) return true;
    return false;
  }

  function buildSupabasePayload(tx: WhereIsItTransaction) {
    const amount = importAmountMode === "net" ? tx.netAmount : tx.paidAmount;
    const txnDate = extractJakartaDate(tx.paidAt || tx.date);
    const brandLabel = activeBrand?.name ?? "External";
    const sourceLabel = tx.source === "strava" ? "Strava" : tx.source === "store" ? "Store" : tx.source;
    const category = tx.source === "strava" ? "Strava / Event" : "Penjualan";
    const paymentMethod = tx.paymentMethod || tx.paymentGateway || "Mayar";
    const customerPart = tx.customerName ? ` (${tx.customerName})` : "";
    const description = `[${brandLabel} ${sourceLabel}] ${tx.orderNumber}${customerPart} — ${tx.description}`;
    const notes = [
      whereIsItSyncTag(tx.id),
      `source:${tx.source}`,
      `paid:${tx.paidAmount}`,
      `fee:${tx.gatewayFee}`,
      `net:${tx.netAmount}`,
      tx.channel ? `channel:${tx.channel}` : null,
      tx.paymentStatus ? `status:${tx.paymentStatus}` : null,
    ]
      .filter(Boolean)
      .join(" | ");

    return {
      brand_id: selectedBrandId,
      channel_id: null,
      kind: "income" as const,
      txn_date: txnDate,
      description,
      category,
      amount: Math.max(0, Math.round(amount)),
      payment_method: paymentMethod,
      ref: tx.orderNumber || tx.id,
      notes,
      payment_status: "sudah_dibayar" as const,
      reimbursed_at: null,
      liability_id: null,
    };
  }

  async function importSingle(tx: WhereIsItTransaction) {
    if (!editable || !selectedBrandId || isAlreadyImported(tx)) return;
    const sb = getSupabase();
    if (!sb) return;
    const payload = buildSupabasePayload(tx);
    const closed = findClosedPeriodForDate(closings, selectedBrandId, payload.txn_date);
    if (closed) {
      setError(
        `Order ${tx.orderNumber} (${formatDateID(payload.txn_date)}) tidak bisa diimpor karena periode ${
          closed.period
        } sudah tutup buku (cut-off ${formatDateID(closed.cutoff_date)}).`
      );
      return;
    }
    setImportingId(tx.id);
    setNotice("");
    setError("");
    const { error: insErr } = await sb.from("transactions").insert(payload);
    setImportingId(null);
    if (insErr) {
      setError(`Gagal impor ${tx.orderNumber}: ${insErr.message}`);
      return;
    }
    setNotice(`Order ${tx.orderNumber} (${formatIDR(payload.amount)}) berhasil diimpor ke pembukuan.`);
    await loadImportedTags(selectedBrandId);
  }

  async function importAllUnimported() {
    if (!editable || !selectedBrandId || !data?.transactions?.length) return;
    const sb = getSupabase();
    if (!sb) return;

    const paidCandidates = data.transactions.filter(
      (tx) =>
        !isAlreadyImported(tx) &&
        (tx.paidAmount > 0 || tx.netAmount > 0) &&
        tx.paymentStatus?.toUpperCase() !== "PENDING"
    );

    const openCandidates = paidCandidates.filter((tx) => {
      const d = extractJakartaDate(tx.paidAt || tx.date);
      return !findClosedPeriodForDate(closings, selectedBrandId, d);
    });
    const skippedClosed = paidCandidates.length - openCandidates.length;

    if (openCandidates.length === 0) {
      setNotice(
        skippedClosed > 0
          ? `${skippedClosed} transaksi dilewati karena masuk ke periode yang sudah tutup buku.`
          : "Semua transaksi berstatus bayar di halaman ini sudah ada di pembukuan."
      );
      return;
    }

    setBulkImporting(true);
    setNotice("");
    setError("");
    const payloads = openCandidates.map(buildSupabasePayload);
    const { error: insErr } = await sb.from("transactions").insert(payloads);
    setBulkImporting(false);

    if (insErr) {
      setError(`Gagal impor massal: ${insErr.message}`);
      return;
    }
    setNotice(
      `${openCandidates.length} transaksi ${activeBrand?.name ?? ""} berhasil diimpor ke pembukuan.` +
        (skippedClosed > 0 ? ` (${skippedClosed} transaksi periode tutup buku dilewati.)` : "")
    );
    await loadImportedTags(selectedBrandId);
  }

  const filteredTransactions = useMemo(() => {
    const list = data?.transactions ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (tx) =>
        tx.orderNumber?.toLowerCase().includes(q) ||
        tx.customerName?.toLowerCase().includes(q) ||
        tx.customerEmail?.toLowerCase().includes(q) ||
        tx.description?.toLowerCase().includes(q) ||
        tx.channel?.toLowerCase().includes(q) ||
        tx.paymentMethod?.toLowerCase().includes(q)
    );
  }, [data, search]);

  const bySource = useMemo(() => normalizeBreakdown(data?.breakdown?.bySource), [data]);
  const byPaymentMethod = useMemo(() => normalizeBreakdown(data?.breakdown?.byPaymentMethod), [data]);
  const byMonth = useMemo(() => normalizeBreakdown(data?.breakdown?.byMonth), [data]);
  const byDay = useMemo(() => normalizeBreakdown(data?.breakdown?.byDay), [data]);

  const unimportedCount = useMemo(() => {
    if (!data?.transactions) return 0;
    return data.transactions.filter(
      (tx) =>
        !isAlreadyImported(tx) &&
        (tx.paidAmount > 0 || tx.netAmount > 0) &&
        tx.paymentStatus?.toUpperCase() !== "PENDING"
    ).length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, importedTags]);

  if (authLoading) {
    return <p className="text-blue-200/70">Memuat data income eksternal…</p>;
  }
  if (!canViewOperations(role)) {
    return <AccessDenied />;
  }

  const summary = data?.summary;
  const pagination = data?.pagination;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-white sm:text-lg">
              Income Eksternal{activeBrand ? ` · ${activeBrand.name}` : ""}
            </h2>
            <span className="inline-flex items-center rounded-full bg-blue-500/20 px-2.5 py-0.5 text-[10px] font-semibold text-blue-200 ring-1 ring-blue-400/30">
              Live API · Multi-Brand
            </span>
            {integrationStatus && (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                  integrationStatus.configured
                    ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/30"
                    : "bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/30"
                }`}
              >
                {integrationStatus.configured
                  ? `Terhubung${integrationStatus.maskedApiKey ? ` · ${integrationStatus.maskedApiKey}` : ""}`
                  : "Belum dikonfigurasi"}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-blue-200/75">
            Tarik dan sinkronkan pemasukan eksternal dari API masing-masing brand di PT Vektora.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {brands.length > 0 && (
            <label className="inline-flex items-center gap-2 rounded-2xl border border-white/15 bg-white/5 px-3 py-1.5 text-[11px]">
              <span className="font-semibold uppercase tracking-wider text-blue-200/80">Brand</span>
              <select
                value={selectedBrandId}
                onChange={(e) => {
                  setOffset(0);
                  setData(null);
                  setSelectedBrandId(e.target.value);
                }}
                className="rounded-xl border-0 bg-slate-900 py-0 pr-1 text-xs font-semibold text-white focus:ring-0"
              >
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {editable && selectedBrandId && (
            <button
              type="button"
              onClick={() => setConfigOpen(true)}
              className="rounded-2xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-blue-200 transition hover:bg-white/10"
            >
              Konfigurasi API
            </button>
          )}
          <button
            type="button"
            onClick={() => fetchIncome({ syncMayar: false })}
            disabled={loading || syncingMayar || !selectedBrandId}
            className="rounded-2xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
          >
            {loading ? "Memuat…" : "Muat Ulang"}
          </button>
          <button
            type="button"
            onClick={() => fetchIncome({ syncMayar: true })}
            disabled={loading || syncingMayar || !selectedBrandId}
            className="rounded-2xl bg-gradient-to-r from-blue-500 to-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg shadow-blue-600/30 transition hover:from-blue-400 hover:to-blue-500 disabled:opacity-50"
          >
            {syncingMayar ? "Menyinkronkan…" : "Sync Mayar Pending"}
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
          <span className="text-xs font-bold uppercase tracking-wider text-blue-200/80">
            Filter Periode &amp; Sumber
          </span>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => {
                const today = toJakartaDateString();
                setOffset(0);
                setStartDate(today);
                setEndDate(today);
              }}
              className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-blue-100 hover:bg-white/10"
            >
              Hari ini
            </button>
            <button
              type="button"
              onClick={() => {
                setOffset(0);
                setStartDate(getDaysAgoJakarta(6));
                setEndDate(toJakartaDateString());
              }}
              className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-blue-100 hover:bg-white/10"
            >
              Minggu ini
            </button>
            <button
              type="button"
              onClick={() => {
                setOffset(0);
                setStartDate(getMonthStartJakarta());
                setEndDate(toJakartaDateString());
              }}
              className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-blue-100 hover:bg-white/10"
            >
              Bulan ini
            </button>
            <button
              type="button"
              onClick={() => {
                setOffset(0);
                setStartDate(getDaysAgoJakarta(30));
                setEndDate(toJakartaDateString());
              }}
              className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-blue-100 hover:bg-white/10"
            >
              30 hari
            </button>
            <button
              type="button"
              onClick={() => {
                setOffset(0);
                const y = toJakartaDateString().slice(0, 4);
                setStartDate(`${y}-01-01`);
                setEndDate(toJakartaDateString());
              }}
              className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-blue-100 hover:bg-white/10"
            >
              Tahun ini
            </button>
            <button
              type="button"
              onClick={() => {
                setOffset(0);
                setStartDate("");
                setEndDate("");
              }}
              className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-medium text-blue-100 hover:bg-white/10"
            >
              Semua tanggal
            </button>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="text-xs text-blue-200/80">
            Dari (Asia/Jakarta)
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setOffset(0);
                setStartDate(e.target.value);
              }}
              className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white"
            />
          </label>
          <label className="text-xs text-blue-200/80">
            Sampai (Asia/Jakarta)
            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                setOffset(0);
                setEndDate(e.target.value);
              }}
              className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white"
            />
          </label>
          <label className="text-xs text-blue-200/80">
            Source
            <select
              value={source}
              onChange={(e) => {
                setOffset(0);
                setSource(e.target.value as WhereIsItSource);
              }}
              className="mt-1 w-full rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-xs text-white"
            >
              <option value="all">Semua Source</option>
              <option value="store">Store</option>
              <option value="strava">Strava</option>
            </select>
          </label>
          <label className="text-xs text-blue-200/80">
            Status Pembayaran
            <select
              value={status}
              onChange={(e) => {
                setOffset(0);
                setStatus(e.target.value as WhereIsItStatus);
              }}
              className="mt-1 w-full rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-xs text-white"
            >
              <option value="paid">Paid &amp; DP (default)</option>
              <option value="pending">Pending saja</option>
              <option value="all">Semua status</option>
            </select>
          </label>
          <label className="text-xs text-blue-200/80">
            Limit per halaman
            <select
              value={limit}
              onChange={(e) => {
                setOffset(0);
                setLimit(Number(e.target.value));
              }}
              className="mt-1 w-full rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-xs text-white"
            >
              <option value={50}>50</option>
              <option value={200}>200</option>
              <option value={500}>500</option>
              <option value={1000}>1000 (maks)</option>
            </select>
          </label>
        </div>
      </Card>

      {error && (
        <Card className="border-rose-400/30 bg-rose-950/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs font-semibold text-rose-200">{error}</p>
            {notConfigured && editable && selectedBrandId && (
              <button
                type="button"
                onClick={() => setConfigOpen(true)}
                className="rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
              >
                Konfigurasi API {activeBrand?.name ?? ""}
              </button>
            )}
          </div>
        </Card>
      )}

      {notice && (
        <Card className="border-emerald-400/30 bg-emerald-950/40 p-4">
          <p className="text-xs font-semibold text-emerald-200">{notice}</p>
        </Card>
      )}

      {summary && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard
            label="Net Income"
            value={formatIDR(summary.netIncome)}
            sub={`Setelah gateway fee ${formatIDR(summary.totalGatewayFee)}`}
            tone="positive"
          />
          <StatCard
            label="Gross Income"
            value={formatIDR(summary.grossIncome)}
            sub={`Subtotal ${formatIDR(summary.totalSubtotal)} · Ongkir ${formatIDR(summary.totalShippingFee)}`}
          />
          <StatCard
            label="Pending Receivable"
            value={formatIDR(summary.pendingReceivable)}
            sub="Sisa tagihan / DP / pending"
            tone={summary.pendingReceivable > 0 ? "warning" : "default"}
          />
          <StatCard
            label="Transaksi &amp; Unit"
            value={`${summary.transactionCount.toLocaleString("id-ID")} trx · ${summary.totalUnits.toLocaleString("id-ID")} unit`}
            sub={`AOV ${formatIDR(summary.averageOrderValue)}`}
          />
        </div>
      )}

      {editable && isSupabaseConfigured && data && data.transactions.length > 0 && (
        <Card className="border-blue-400/25 bg-blue-950/30 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white">
                Sinkronisasi ke Pembukuan · {activeBrand?.name ?? "Brand"}
              </h3>
              <p className="mt-0.5 text-xs text-blue-100/75">
                Impor transaksi berstatus bayar ke tabel <code className="rounded bg-white/10 px-1">transactions</code>{" "}
                dengan deduplikasi otomatis dan perlindungan Tutup Buku.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={importAmountMode}
                onChange={(e) => setImportAmountMode(e.target.value as "net" | "paid")}
                className="rounded-xl border border-white/15 bg-slate-900 px-3 py-1.5 text-xs text-white"
              >
                <option value="net">Catat Net Amount (setelah fee)</option>
                <option value="paid">Catat Paid Amount (gross)</option>
              </select>
              <button
                type="button"
                onClick={importAllUnimported}
                disabled={bulkImporting || unimportedCount === 0 || !selectedBrandId}
                className="rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-bold text-white shadow shadow-emerald-600/30 transition hover:bg-emerald-500 disabled:opacity-50"
              >
                {bulkImporting
                  ? "Mengimpor…"
                  : unimportedCount > 0
                  ? `Impor ${unimportedCount} Transaksi Baru`
                  : "Semua Sudah Diimpor"}
              </button>
              <Link
                href="/transactions"
                className="rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-white/10"
              >
                Buka Transaksi ↗
              </Link>
            </div>
          </div>
        </Card>
      )}

      {data && (
        <div className="grid gap-3.5 md:grid-cols-2">
          <BreakdownCard title="Breakdown per Source" rows={bySource} />
          <BreakdownCard title="Breakdown per Metode Pembayaran" rows={byPaymentMethod} />
          <BreakdownCard title="Breakdown per Bulan" rows={byMonth} />
          <BreakdownCard title="Breakdown per Hari" rows={byDay} />
        </div>
      )}

      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-white">
              Daftar Transaksi Eksternal ({filteredTransactions.length}
              {pagination ? ` dari ${pagination.total}` : ""})
            </h3>
            {pagination && (
              <p className="text-[11px] text-slate-400">
                Menampilkan offset {pagination.offset + 1}–{pagination.offset + (data?.transactions?.length ?? 0)}
              </p>
            )}
          </div>

          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari order, pelanggan, deskripsi…"
            className="w-full rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs text-white placeholder:text-slate-400 sm:w-64"
          />
        </div>

        {loading ? (
          <div className="mt-4 space-y-2">
            <div className="h-14 animate-pulse rounded-2xl bg-white/5" />
            <div className="h-14 animate-pulse rounded-2xl bg-white/5" />
            <div className="h-14 animate-pulse rounded-2xl bg-white/5" />
          </div>
        ) : (
          <ul className="mt-3.5 space-y-2">
            {filteredTransactions.map((tx) => {
              const imported = isAlreadyImported(tx);
              const isPending = tx.paymentStatus?.toUpperCase() === "PENDING";
              const isDp = tx.paymentStatus?.toUpperCase() === "DP";
              return (
                <li
                  key={tx.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.03] px-3.5 py-3 text-xs transition hover:bg-white/[0.06]"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-bold text-white">{tx.orderNumber}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          tx.source === "strava"
                            ? "bg-orange-500/20 text-orange-200 ring-1 ring-orange-400/30"
                            : "bg-blue-500/20 text-blue-200 ring-1 ring-blue-400/30"
                        }`}
                      >
                        {tx.source}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          isPending
                            ? "bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/30"
                            : isDp
                            ? "bg-indigo-500/20 text-indigo-200 ring-1 ring-indigo-400/30"
                            : "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/30"
                        }`}
                      >
                        {tx.paymentStatus}
                      </span>
                      {tx.orderStatus && (
                        <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-slate-300">
                          {tx.orderStatus}
                        </span>
                      )}
                      {imported && (
                        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                          ✓ Sudah di Pembukuan
                        </span>
                      )}
                    </div>

                    <p className="break-words text-xs text-slate-200">
                      {tx.description} {tx.qty > 1 ? `(${tx.qty} pcs)` : ""}
                    </p>

                    <p className="text-[11px] text-slate-400">
                      {formatDateID(tx.paidAt || tx.date)}
                      {tx.customerName ? ` · ${tx.customerName}` : ""}
                      {tx.customerEmail ? ` (${tx.customerEmail})` : ""}
                      {tx.paymentMethod ? ` · ${tx.paymentMethod}` : ""}
                      {tx.paymentGateway ? ` via ${tx.paymentGateway}` : ""}
                      {tx.channel ? ` · ${tx.channel}` : ""}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <div className="text-right">
                      <p className={`text-xs font-bold sm:text-sm ${isPending ? "text-amber-300" : "text-emerald-300"}`}>
                        Net {formatIDR(tx.netAmount)}
                      </p>
                      <p className="text-[10px] text-slate-400">
                        Paid {formatIDR(tx.paidAmount)}
                        {tx.gatewayFee > 0 ? ` · Fee ${formatIDR(tx.gatewayFee)}` : ""}
                        {tx.pendingAmount > 0 ? ` · Sisa ${formatIDR(tx.pendingAmount)}` : ""}
                      </p>
                    </div>

                    {editable && isSupabaseConfigured && !isPending && !imported && selectedBrandId && (
                      <button
                        type="button"
                        onClick={() => importSingle(tx)}
                        disabled={importingId === tx.id}
                        className="rounded-xl border border-emerald-400/30 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-50"
                      >
                        {importingId === tx.id ? "Menyimpan…" : "+ Impor"}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}

            {filteredTransactions.length === 0 && !error && (
              <li className="rounded-2xl border border-white/5 bg-white/[0.02] py-8 text-center text-sm text-slate-400">
                Tidak ada transaksi eksternal untuk filter ini.
              </li>
            )}
          </ul>
        )}

        {pagination && (pagination.offset > 0 || pagination.hasMore) && (
          <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3">
            <button
              type="button"
              disabled={pagination.offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, pagination.offset - limit))}
              className="rounded-xl border border-white/15 bg-white/5 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-40"
            >
              ← Sebelumnya
            </button>
            <span className="text-xs text-slate-400">
              Total {pagination.total.toLocaleString("id-ID")} transaksi
            </span>
            <button
              type="button"
              disabled={!pagination.hasMore || loading}
              onClick={() => setOffset(pagination.offset + limit)}
              className="rounded-xl border border-white/15 bg-white/5 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-white/10 disabled:opacity-40"
            >
              Berikutnya →
            </button>
          </div>
        )}
      </Card>

      <WhereIsItConfigModal
        open={configOpen}
        onClose={() => setConfigOpen(false)}
        brandId={selectedBrandId}
        brandName={activeBrand?.name}
        onSaved={(cfg) => {
          setIntegrationStatus(cfg);
          fetchIncome({ syncMayar: false });
        }}
      />
    </div>
  );
}

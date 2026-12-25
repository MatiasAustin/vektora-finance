"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getSupabase, isSupabaseConfigured } from "@/lib/supabase";
import { computeFeeSplit, fixedCostOpex, latestFeeSplitsByBrand, summarize } from "@/lib/types";
import type {
  AssetRow,
  BookClosingRow,
  Brand,
  EmployeeRow,
  FeeSplitRow,
  LiabilityRow,
  Profile,
  TransactionRow,
} from "@/lib/types";
import { formatDateID, formatIDR } from "@/lib/format";
import type { BrandEnvelopeBalance } from "@/lib/envelopes";
import { BrandSelect, Card, EmptySupabase, StatCard } from "@/components/ui";
import { ShareSummaryModal } from "@/components/ShareSummaryModal";
import { PeriodFilterBar } from "@/components/PeriodFilterBar";
import {
  createDefaultPeriodFilter,
  filterTransactionsByPeriod,
  getPeriodRange,
  type PeriodFilterState,
} from "@/lib/period";
import { canEdit, useAuth } from "@/lib/auth";

export default function DashboardPage() {
  const { role, profile, loading: authLoading } = useAuth();
  const editable = canEdit(role, profile);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [txns, setTxns] = useState<TransactionRow[]>([]);
  const [assets, setAssets] = useState<AssetRow[]>([]);
  const [liabilities, setLiabilities] = useState<LiabilityRow[]>([]);
  const [employees, setEmployees] = useState<EmployeeRow[]>([]);
  const [feeSplits, setFeeSplits] = useState<FeeSplitRow[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [closings, setClosings] = useState<BookClosingRow[]>([]);
  const [brandId, setBrandId] = useState("all");
  const [periodFilter, setPeriodFilter] = useState<PeriodFilterState>(() =>
    createDefaultPeriodFilter("all")
  );
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null);
  const [envelopesByBrand, setEnvelopesByBrand] = useState<BrandEnvelopeBalance[]>([]);
  const [retainedTarget, setRetainedTarget] = useState<BrandEnvelopeBalance | null>(null);
  const [retainedForm, setRetainedForm] = useState({
    amount: "",
    date: new Date().toISOString().slice(0, 10),
    reason: "",
  });
  const [retainedBusy, setRetainedBusy] = useState(false);
  const [retainedMsg, setRetainedMsg] = useState("");

  const loadEnvelopes = useCallback(async (targetBrandId: string) => {
    try {
      const res = await fetch(`/api/envelopes?brandId=${encodeURIComponent(targetBrandId || "all")}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const json = (await res.json()) as { envelopesByBrand?: BrandEnvelopeBalance[] };
        if (Array.isArray(json.envelopesByBrand)) {
          setEnvelopesByBrand(json.envelopesByBrand);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  const load = useCallback(async () => {
    const sb = getSupabase();
    if (!sb) {
      setLoading(false);
      return;
    }
    const [b, t, a, l, e, f, p, bc] = await Promise.all([
      sb.from("brands").select("*").eq("is_active", true).order("name"),
      sb
        .from("transactions")
        .select("*, brands(name), channels(name)")
        .order("txn_date", { ascending: false })
        .limit(5000),
      sb.from("assets").select("*, brands(name)"),
      sb.from("liabilities").select("*, brands(name)"),
      sb.from("employees").select("*, brands(name)").eq("is_active", true),
      sb.from("fee_splits").select("*, brands(name)").order("effective_from", { ascending: false }),
      sb.from("profiles").select("*").eq("active", true).order("full_name"),
      sb.from("book_closings").select("*, brands(name)").order("period", { ascending: false }),
    ]);
    const firstError = [b, t, a, l, e, f].find((r) => r.error)?.error;
    if (firstError) {
      setLoadError(firstError.message);
    } else {
      setLoadError("");
    }
    if (b.data) setBrands(b.data as Brand[]);
    if (t.data) setTxns(t.data as TransactionRow[]);
    if (a.data) setAssets(a.data as AssetRow[]);
    if (l.data) setLiabilities(l.data as LiabilityRow[]);
    if (e.data) setEmployees(e.data as EmployeeRow[]);
    if (f.data) setFeeSplits(latestFeeSplitsByBrand(f.data as FeeSplitRow[]));
    if (p.data) setProfiles(p.data as Profile[]);
    if (bc.data) setClosings(bc.data as BookClosingRow[]);
    setLastLoadedAt(new Date());
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!authLoading && role && role !== "karyawan") {
      loadEnvelopes(brandId);
    }
  }, [authLoading, role, brandId, loadEnvelopes]);

  async function refresh() {
    setRefreshing(true);
    await Promise.all([load(), loadEnvelopes(brandId)]);
    setRefreshing(false);
  }

  async function handleUseRetained(e: React.FormEvent) {
    e.preventDefault();
    if (!retainedTarget || !editable) return;
    setRetainedBusy(true);
    setRetainedMsg("");
    try {
      const res = await fetch("/api/envelopes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "use_retained",
          brandId: retainedTarget.brandId,
          amount: Number(retainedForm.amount),
          date: retainedForm.date,
          reason: retainedForm.reason,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setRetainedMsg(json.error || `Gagal mencatat pemakaian (HTTP ${res.status})`);
        return;
      }
      setRetainedTarget(null);
      setRetainedForm({
        amount: "",
        date: new Date().toISOString().slice(0, 10),
        reason: "",
      });
      await loadEnvelopes(brandId);
    } finally {
      setRetainedBusy(false);
    }
  }

  const periodRange = useMemo(
    () => getPeriodRange(periodFilter, closings, brandId),
    [periodFilter, closings, brandId]
  );

  const periodTxns = useMemo(
    () => filterTransactionsByPeriod(txns, periodFilter, closings, brandId),
    [txns, periodFilter, closings, brandId]
  );

  const filteredTxns = useMemo(
    () => (brandId === "all" ? periodTxns : periodTxns.filter((t) => t.brand_id === brandId)),
    [periodTxns, brandId]
  );

  const rawSum = useMemo(() => summarize(filteredTxns), [filteredTxns]);
  const activeClosing = periodFilter.mode === "closing" ? periodRange.closing : undefined;
  const sum = useMemo(() => {
    if (activeClosing) {
      return {
        income: activeClosing.income,
        expense: activeClosing.expense,
        debtPaid: activeClosing.debt_paid,
        feePaid: activeClosing.fee_paid,
        belumReimburse: activeClosing.belum_reimburse,
        operatingProfit: activeClosing.operating_profit,
        net: activeClosing.net_cash,
      };
    }
    return rawSum;
  }, [activeClosing, rawSum]);

  const totalAssets = useMemo(
    () =>
      assets
        .filter((a) => brandId === "all" || a.brand_id === brandId)
        .reduce((s, a) => s + a.total_price, 0),
    [assets, brandId]
  );
  const companyDebt = useMemo(
    () =>
      liabilities
        .filter((l) => l.paid_by === "company" && (brandId === "all" || l.brand_id === brandId))
        .reduce((s, l) => s + l.remaining_amount, 0),
    [liabilities, brandId]
  );
  const opexFixed = useMemo(
    () => fixedCostOpex(employees.filter((e) => brandId === "all" || e.brand_id === brandId)),
    [employees, brandId]
  );
  const belumList = useMemo(
    () => filteredTxns.filter((t) => t.payment_status === "belum_reimburse"),
    [filteredTxns]
  );

  // Ringkasan per brand untuk bagian "Cards" Finora (mengikuti filter periode aktif)
  const perBrandSummary = useMemo(() => {
    const byBrand = new Map<string, TransactionRow[]>();
    for (const t of periodTxns) {
      const list = byBrand.get(t.brand_id) ?? [];
      list.push(t);
      byBrand.set(t.brand_id, list);
    }
    const m = new Map<string, ReturnType<typeof summarize>>();
    for (const [bid, list] of byBrand) m.set(bid, summarize(list));
    return m;
  }, [periodTxns]);

  const activeSplit = useMemo(() => {
    if (brandId !== "all") return feeSplits.find((f) => f.brand_id === brandId);
    let best: FeeSplitRow | undefined;
    let bestNet = -Infinity;
    for (const f of feeSplits) {
      const n = perBrandSummary.get(f.brand_id)?.operatingProfit ?? 0;
      if (n > bestNet) {
        bestNet = n;
        best = f;
      }
    }
    return best;
  }, [feeSplits, brandId, perBrandSummary]);

  const activeSplitNet = useMemo(
    () => (activeSplit ? perBrandSummary.get(activeSplit.brand_id)?.operatingProfit ?? 0 : 0),
    [activeSplit, perBrandSummary]
  );
  const fee = useMemo(
    () => (activeSplit ? computeFeeSplit(activeSplitNet, activeSplit) : null),
    [activeSplitNet, activeSplit]
  );

  if (!isSupabaseConfigured) {
    return (
      <div className="space-y-5">
        {/* Hero Finora Preview walau Supabase belum terhubung */}
        <div className="pt-1">
          <p className="text-xs font-medium text-blue-200/80">Total Balance</p>
          <div className="mt-0.5 flex items-baseline gap-1">
            <span className="text-2xl font-black tracking-tight text-white sm:text-3xl">Rp0</span>
            <span className="text-sm font-bold text-blue-200/50">,00</span>
          </div>
        </div>
        <EmptySupabase />
        <Card>
          <h2 className="text-sm font-bold text-white">Struktur Multi-Brand Vektora Finance</h2>
          <p className="mt-1.5 text-xs text-blue-100/75">
            Holding PT Vektora → brand WhereIsIt &amp; Moonimo → channel (Direct TF, Shopee, Website, dan channel baru)
            → transaksi, aset, hutang, karyawan, slip gaji, dan fee split.
          </p>
        </Card>
      </div>
    );
  }

  if (loading || authLoading) {
    return (
      <div className="space-y-4 py-6">
        <div className="h-20 w-64 animate-pulse rounded-3xl bg-white/10" />
        <div className="grid grid-cols-2 gap-4">
          <div className="h-44 animate-pulse rounded-3xl bg-white/10" />
          <div className="h-44 animate-pulse rounded-3xl bg-white/10" />
        </div>
      </div>
    );
  }

  // Karyawan: hanya slip gaji sendiri — tanpa total perusahaan.
  if (role === "karyawan") {
    return (
      <div className="space-y-5">
        <Card>
          <p className="text-xs text-blue-200/80">Halo, {profile?.full_name ?? "karyawan Vektora"}!</p>
          <h2 className="mt-1 text-base font-bold text-white sm:text-lg">Slip Gaji Saya</h2>
          <p className="mt-1.5 text-xs text-blue-100/75">
            Kamu hanya bisa melihat slip gajimu sendiri. Total keuangan perusahaan, transaksi, dan fee split tidak
            ditampilkan untuk peran karyawan.
          </p>
          <Link
            href="/payslips"
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-blue-500 to-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-lg shadow-blue-600/30"
          >
            Lihat slip gaji saya →
          </Link>
        </Card>
      </div>
    );
  }

  // Quick Actions 8 item (2 baris x 4 kolom) persis seperti referensi Finora
  // Setiap tombol memiliki URL tujuan yang SPESIFIK (tidak lagi ambigu menuju /transactions tanpa parameter).
  const quickActions = [
    {
      href: "/transactions?action=income",
      label: "Income",
      sub: "Tambah masuk",
      icon: (
        <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3v14" />
          <path d="m6 11 6 6 6-6" />
          <path d="M4 21h16" />
        </svg>
      ),
    },
    {
      href: "/transactions?action=expense",
      label: "Pengeluaran",
      sub: "Biaya OPEX",
      icon: (
        <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 17V3" />
          <path d="m6 9 6-6 6 6" />
          <path d="M4 21h16" />
        </svg>
      ),
    },
    {
      href: "/transactions?status=belum_reimburse",
      label: "Reimburse",
      sub: `${belumList.length} antrean`,
      icon: (
        <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
          <path d="M3 3v5h5" />
          <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
          <path d="M16 16h5v5" />
        </svg>
      ),
    },
    {
      href: "/transactions?action=debt",
      label: "Bayar Hutang",
      sub: "Cicilan",
      icon: (
        <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2" y="5" width="20" height="14" rx="2.5" />
          <path d="M2 10h20" />
          <path d="M6 15h4" />
        </svg>
      ),
    },
    {
      href: "/assets",
      label: "Aset",
      sub: "Investasi",
      icon: (
        <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
          <path d="M3.27 6.96 12 12.01l8.73-5.05" />
          <path d="M12 22.08V12" />
        </svg>
      ),
    },
    {
      href: "/fee-split",
      label: "Fee Split",
      sub: "Dividen & Fee",
      icon: (
        <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21.21 15.89A10 10 0 1 1 8 2.83" />
          <path d="M22 12A10 10 0 0 0 12 2v10z" />
        </svg>
      ),
    },
    {
      href: "/payslips",
      label: "Slip Gaji",
      sub: "Payroll",
      icon: (
        <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
          <path d="M8 13h8" />
          <path d="M8 17h5" />
        </svg>
      ),
    },
    {
      href: "/invoices",
      label: "Auto Invoice",
      sub: "Logo Brand",
      icon: (
        <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1-2-1Z" />
          <path d="M8 10h8" />
          <path d="M8 14h6" />
        </svg>
      ),
    },
  ];

  const activeBrandObj = brands.find((b) => b.id === brandId);

  return (
    <div className="space-y-6">
      {loadError && (
        <Card className="border-rose-400/30 bg-rose-950/50">
          <h3 className="font-bold text-rose-200">Data tidak bisa dibaca dari Supabase</h3>
          <p className="mt-1 text-sm text-rose-100/80">
            {loadError}. Bila ini soal izin (RLS), kemungkinan profil login kamu belum dibuat — minta admin membuatkan
            profil di halaman Tim &amp; Pengguna.
          </p>
        </Card>
      )}

      {!authLoading && profile === null && (
        <Card className="border-amber-400/30 bg-amber-950/50">
          <h3 className="font-bold text-amber-200">Profil belum dibuat — data tidak bisa dibaca</h3>
          <p className="mt-1 text-sm text-amber-100/85">
            Kamu sudah login, tapi tidak ada baris profil untuk akun ini di tabel <code>profiles</code>, sehingga RLS
            menolak pembacaan data. Minta admin (Matias) membuatkan profilmu di halaman Tim &amp; Pengguna.
          </p>
        </Card>
      )}

      {/* TOTAL BALANCE HERO — Persis gaya Finora di atas latar gradasi biru */}
      <section className="flex flex-col justify-between gap-3 pt-1 sm:flex-row sm:items-end">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs font-medium text-blue-100/85">
              Total Balance {activeBrandObj ? `· ${activeBrandObj.name}` : "(Semua Brand)"}
            </p>
            <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-white/15 bg-white/15 px-2.5 py-1 text-[10px] font-semibold leading-none text-blue-100">
              Terhitung
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-baseline gap-1">
            <span className="break-words text-2xl font-black tracking-tight text-white sm:text-3xl">
              {formatIDR(sum.net)}
            </span>
            <span className="text-sm font-bold text-blue-200/55">,00</span>
          </div>
          <p className="mt-1.5 text-xs text-blue-100/80">
            Income <b className="text-white">{formatIDR(sum.income)}</b> · OPEX{" "}
            <b className="text-white">{formatIDR(sum.expense)}</b>
            {sum.debtPaid > 0 && (
              <>
                {" "}· Bayar Hutang <b className="text-blue-200">{formatIDR(sum.debtPaid)}</b>
              </>
            )}
            {sum.feePaid > 0 && (
              <>
                {" "}· Fee Dibayar <b className="text-emerald-200">{formatIDR(sum.feePaid)}</b>
              </>
            )}{" "}
            · Belum reimburse{" "}
            <b className="text-amber-200">{formatIDR(sum.belumReimburse)}</b>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <BrandSelect brands={brands} value={brandId} onChange={setBrandId} />
          <button
            type="button"
            onClick={() => setShareOpen(true)}
            title="Buat & bagikan ringkasan tutup buku ke WhatsApp"
            className="inline-flex items-center gap-1.5 rounded-2xl border border-emerald-400/35 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-100 backdrop-blur-md transition hover:bg-emerald-500/35 hover:text-white"
          >
            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="18" cy="5" r="3" />
              <circle cx="6" cy="12" r="3" />
              <circle cx="18" cy="19" r="3" />
              <line x1="8.59" y1="13.51" x2="15.42" y2="17.49" />
              <line x1="15.41" y1="6.51" x2="8.59" y2="10.49" />
            </svg>
            <span>Share Ringkasan WA</span>
          </button>
          <button
            onClick={refresh}
            disabled={refreshing}
            title="Muat ulang data dari Supabase"
            className="inline-flex items-center gap-1.5 rounded-2xl border border-white/15 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white backdrop-blur-md transition hover:bg-white/20 disabled:opacity-60"
          >
            <span>{refreshing ? "Memuat…" : "↻ Refresh"}</span>
          </button>
        </div>
      </section>

      <PeriodFilterBar
        value={periodFilter}
        onChange={setPeriodFilter}
        closings={closings}
        brandId={brandId}
      />

      {/* CARDS SECTION — Kartu glossy bergaya VISA / Mastercard Finora untuk tiap Brand + kartu Holding */}
      <section>
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold tracking-tight text-white">Cards</h2>
            <span className="text-[11px] text-blue-200/70">· Klik kartu untuk filter brand</span>
          </div>
          {editable ? (
            <Link
              href="/brands"
              className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-white/15 bg-white/10 px-3 py-1 text-[11px] font-semibold leading-none text-blue-100 transition hover:bg-white/20 hover:text-white"
            >
              Add +
            </Link>
          ) : (
            <Link href="/brands" className="text-[11px] font-semibold text-blue-300 hover:text-white">
              Lihat Brand →
            </Link>
          )}
        </div>

        <div className="no-scrollbar flex gap-3.5 overflow-x-auto pb-2">
          {/* Kartu tiap brand bergaya kartu bank glossy Finora */}
          {brands.map((b, idx) => {
            const bSum = perBrandSummary.get(b.id) ?? {
              income: 0,
              expense: 0,
              debtPaid: 0,
              feePaid: 0,
              belumReimburse: 0,
              operatingProfit: 0,
              net: 0,
            };
            const bSplit = feeSplits.find((f) => f.brand_id === b.id);
            const isSelected = brandId === b.id;
            const codeTail = b.slug.slice(0, 4).toUpperCase().padEnd(4, "0");
            return (
              <button
                key={b.id}
                type="button"
                onClick={() => setBrandId(isSelected ? "all" : b.id)}
                className={`${
                  idx % 2 === 0 ? "finora-glossy-card" : "finora-glossy-card-alt"
                } group relative flex min-w-[235px] max-w-[275px] flex-1 shrink-0 flex-col justify-between rounded-3xl p-4 text-left text-white transition duration-200 hover:-translate-y-0.5 ${
                  isSelected ? "ring-2 ring-white" : ""
                }`}
              >
                {/* Dekorasi lengkungan cahaya seperti kartu referensi Finora */}
                <div className="pointer-events-none absolute -right-10 -top-10 h-32 w-32 rounded-full bg-white/15 blur-2xl" />
                <div className="flex items-center justify-between gap-2.5">
                  {idx % 2 === 0 ? (
                    <span className="truncate text-xs font-black italic tracking-wider text-white/95">
                      {b.name.toUpperCase()}
                    </span>
                  ) : (
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="h-4 w-4 shrink-0 rounded-full bg-white/80" />
                      <span className="-ml-2.5 h-4 w-4 shrink-0 rounded-full bg-blue-200/60" />
                      <span className="ml-1 truncate text-xs font-bold text-white/95">{b.name}</span>
                    </div>
                  )}
                  <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-white/15 bg-black/25 px-2.5 py-1 text-[10px] font-semibold leading-none text-blue-100">
                    {isSelected ? "Filter Aktif ✓" : b.is_active ? "Brand Aktif" : "Nonaktif"}
                  </span>
                </div>

                <div className="my-4">
                  <p className="truncate text-[11px] font-medium text-blue-100/80">
                    Total Balance · {b.name}
                  </p>
                  <p className="mt-0.5 truncate text-lg font-black tracking-tight text-white">
                    {formatIDR(bSum.net)}
                  </p>
                  <p className="mt-1 truncate text-[10px] text-blue-100/75">
                    {b.segment ? b.segment : `In: ${formatIDR(bSum.income)} · Out: ${formatIDR(bSum.expense)}`}
                  </p>
                </div>

                <div className="flex items-center justify-between text-[11px] font-medium text-blue-100/85">
                  <span className="tracking-widest">**** {codeTail}</span>
                  <span>
                    {bSplit ? `${bSplit.dividend_pct}/${bSplit.management_fee_pct}/${bSplit.retained_pct}` : "11/26"}
                  </span>
                </div>
              </button>
            );
          })}

          {/* Kartu Aset & Hutang Perusahaan */}
          <Link
            href="/assets"
            className="finora-glossy-card-alt relative flex min-w-[235px] max-w-[275px] flex-1 shrink-0 flex-col justify-between rounded-3xl p-4 text-left text-white transition duration-200 hover:-translate-y-0.5"
          >
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-1">
                <span className="h-4 w-4 shrink-0 rounded-full bg-white/80" />
                <span className="-ml-2 h-4 w-4 shrink-0 rounded-full bg-blue-300/60" />
              </div>
              <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-white/15 bg-white/15 px-2.5 py-1 text-[10px] font-semibold leading-none text-white">
                Portfolio
              </span>
            </div>
            <div className="my-4">
              <p className="text-[11px] font-medium text-blue-100/80">Nilai Investasi &amp; Aset</p>
              <p className="mt-0.5 truncate text-lg font-black tracking-tight text-white">{formatIDR(totalAssets)}</p>
              <p className="mt-1 truncate text-[10px] text-blue-100/75">
                Sisa Hutang PT: {formatIDR(companyDebt)}
              </p>
            </div>
            <div className="flex items-center justify-between text-[11px] font-medium text-blue-100/85">
              <span className="tracking-widest">**** ASET</span>
              <span>OPEX {formatIDR(opexFixed)}</span>
            </div>
          </Link>
        </div>
      </section>

      {/* QUICK ACTIONS — Grid 2x4 Ikon Bulat/Kotak Gelap persis Finora */}
      <Card className="p-4 sm:p-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-white">Quick Actions</h3>
          <span className="text-[11px] text-blue-200/70">Pintasan langsung</span>
        </div>
        <div className="mt-3.5 grid grid-cols-4 gap-2.5 sm:gap-3.5">
          {quickActions.map((item) => (
            <Link
              key={item.label}
              href={item.href}
              className="group flex flex-col items-center text-center transition"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-white/12 bg-white/[0.06] p-2.5 text-blue-100 shadow-inner transition group-hover:scale-105 group-hover:border-blue-400/50 group-hover:bg-blue-500/20 group-hover:text-white">
                {item.icon}
              </div>
              <span className="mt-1.5 text-[11px] font-semibold text-slate-100 group-hover:text-blue-300">
                {item.label}
              </span>
              <span className="hidden text-[10px] text-slate-400 sm:block">{item.sub}</span>
            </Link>
          ))}
        </div>
      </Card>

      {/* 4 Metrik Ringkas */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Total Income" value={formatIDR(sum.income)} sub="Pemasukan terhitung" tone="positive" />
        <StatCard
          label="Pengeluaran OPEX"
          value={formatIDR(sum.expense)}
          sub={sum.debtPaid > 0 ? `+ Bayar hutang ${formatIDR(sum.debtPaid)}` : "OPEX sudah dibayar"}
          tone="negative"
        />
        <StatCard label="Nilai Aset" value={formatIDR(totalAssets)} sub="Printer, bahan, inventaris" />
        <StatCard label="Hutang Perusahaan" value={formatIDR(companyDebt)} sub="Di luar hutang investor" tone="warning" />
      </div>

      {/* SALDO AMPLOP PER BRAND */}
      {envelopesByBrand.length > 0 && (
        <div className="space-y-4">
          {envelopesByBrand.map((env) => (
            <Card key={env.brandId} className="space-y-4 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white sm:text-base">
                    Saldo Amplop — {env.brandName}
                  </h3>
                  <p className="text-[11px] text-blue-200/75">
                    Pembagian kas virtual ke amplop operasional, cadangan dividen, laba ditahan, &amp; fee tim.
                  </p>
                </div>
                <div className="rounded-xl border border-white/15 bg-white/[0.04] px-3 py-1.5 text-right">
                  <p className="text-[10px] text-blue-200/75">Total Kas Buku (blu + Mayar + Shopee)</p>
                  <p className="text-sm font-black text-white">{formatIDR(env.totalBookCash)}</p>
                </div>
              </div>

              {env.warning.isBreaching && (
                <div className="rounded-2xl border border-rose-400/40 bg-rose-500/15 px-4 py-3 text-xs text-rose-100">
                  <p className="font-bold text-rose-200">
                    ⚠ Peringatan Tembus Cadangan!
                  </p>
                  <p className="mt-0.5">{env.warning.message}</p>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div
                  className={`rounded-2xl border p-3.5 ${
                    env.envelopes.operatingCash < 0
                      ? "border-rose-400/40 bg-rose-500/10"
                      : "border-emerald-400/25 bg-emerald-500/10"
                  }`}
                >
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-blue-200/80">
                    1. Kas Operasional
                  </p>
                  <p
                    className={`mt-1 text-base font-black ${
                      env.envelopes.operatingCash < 0 ? "text-rose-300" : "text-emerald-300"
                    }`}
                  >
                    {formatIDR(env.envelopes.operatingCash)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-300">
                    Uang bebas untuk belanja (Kas Buku − Cadangan).
                  </p>
                </div>

                <div className="rounded-2xl border border-blue-400/25 bg-blue-500/10 p-3.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-blue-200/80">
                    2. Cadangan Dividen (Cair Tahunan)
                  </p>
                  <p className="mt-1 text-base font-black text-white">
                    {formatIDR(env.envelopes.dividendReserve)}
                  </p>
                  {env.dividendByRecipient.length > 0 ? (
                    <ul className="mt-1.5 space-y-0.5 text-[11px] text-slate-300">
                      {env.dividendByRecipient.map((d) => (
                        <li key={d.recipientName} className="flex justify-between gap-2">
                          <span className="truncate">{d.recipientName}</span>
                          <b className="shrink-0 text-white">{formatIDR(d.amount)}</b>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-[11px] text-slate-400">Belum ada dividen tercatat.</p>
                  )}
                </div>

                <div className="flex flex-col justify-between rounded-2xl border border-indigo-400/25 bg-indigo-500/10 p-3.5">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-blue-200/80">
                      3. Laba Ditahan
                    </p>
                    <p className="mt-1 text-base font-black text-white">
                      {formatIDR(env.envelopes.retainedEarnings)}
                    </p>
                    <p className="mt-1 text-[11px] text-slate-300">
                      Akumulasi {formatIDR(env.retainedDetails.accumulated)}
                      {env.retainedDetails.used > 0
                        ? ` · Terpakai ${formatIDR(env.retainedDetails.used)}`
                        : ""}
                    </p>
                  </div>
                  {editable && env.retainedDetails.remaining > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setRetainedMsg("");
                        setRetainedTarget(env);
                      }}
                      className="mt-2.5 w-full rounded-xl border border-indigo-300/35 bg-indigo-500/25 px-3 py-1.5 text-[11px] font-bold text-indigo-100 hover:bg-indigo-500/40"
                    >
                      Pakai Laba Ditahan
                    </button>
                  )}
                </div>

                <div className="rounded-2xl border border-amber-400/25 bg-amber-500/10 p-3.5">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-blue-200/80">
                    4. Mgmt Fee Belum Dibayar
                  </p>
                  <p className="mt-1 text-base font-black text-amber-200">
                    {formatIDR(env.envelopes.unpaidManagementFee)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-300">
                    Kewajiban management fee periode tutup buku yang belum ditransfer ke tim.
                  </p>
                </div>
              </div>

              {env.retainedDetails.usages.length > 0 && (
                <div className="rounded-2xl border border-white/10 bg-black/20 p-3 text-xs">
                  <p className="font-semibold text-blue-200">
                    Riwayat Pemakaian Laba Ditahan ({env.retainedDetails.usages.length})
                  </p>
                  <ul className="mt-1.5 space-y-1 text-[11px] text-slate-300">
                    {env.retainedDetails.usages.slice(0, 5).map((u) => (
                      <li key={u.id} className="flex flex-wrap justify-between gap-2">
                        <span>
                          {formatDateID(u.usage_date)} — {u.reason}
                        </span>
                        <b className="text-amber-300">−{formatIDR(u.amount)}</b>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}

      {/* Modal Pakai Laba Ditahan */}
      {retainedTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setRetainedTarget(null)}
        >
          <div className="w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <Card className="space-y-4 p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-white">
                    Pakai Laba Ditahan — {retainedTarget.brandName}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Saldo tersedia: <b className="text-white">{formatIDR(retainedTarget.retainedDetails.remaining)}</b>.
                    Pemakaian akan menambah Kas Operasional secara virtual.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRetainedTarget(null)}
                  className="rounded-lg px-2 py-1 text-xs text-slate-400 hover:bg-white/10 hover:text-white"
                >
                  ✕
                </button>
              </div>
              <form onSubmit={handleUseRetained} className="space-y-3 text-xs">
                <label className="block">
                  <span className="text-blue-200">Nominal (Rp)</span>
                  <input
                    type="number"
                    min={1}
                    max={retainedTarget.retainedDetails.remaining}
                    required
                    value={retainedForm.amount}
                    onChange={(e) => setRetainedForm((f) => ({ ...f, amount: e.target.value }))}
                    placeholder="Contoh: 250000"
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
                  />
                </label>
                <label className="block">
                  <span className="text-blue-200">Tanggal</span>
                  <input
                    type="date"
                    required
                    value={retainedForm.date}
                    onChange={(e) => setRetainedForm((f) => ({ ...f, date: e.target.value }))}
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
                  />
                </label>
                <label className="block">
                  <span className="text-blue-200">Alasan Pemakaian</span>
                  <input
                    type="text"
                    required
                    value={retainedForm.reason}
                    onChange={(e) => setRetainedForm((f) => ({ ...f, reason: e.target.value }))}
                    placeholder="Mis. Restock bahan baku mendesak / beli alat produksi"
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
                  />
                </label>
                {retainedMsg && (
                  <p className="rounded-xl border border-rose-400/30 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                    {retainedMsg}
                  </p>
                )}
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setRetainedTarget(null)}
                    className="rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 font-semibold text-slate-200"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={retainedBusy}
                    className="rounded-xl bg-indigo-600 px-4 py-2 font-bold text-white hover:bg-indigo-500 disabled:opacity-50"
                  >
                    {retainedBusy ? "Menyimpan…" : "Simpan Pemakaian"}
                  </button>
                </div>
              </form>
            </Card>
          </div>
        </div>
      )}

      {/* LAST TRANSACTIONS & BELUM REIMBURSE — Gaya daftar Finora dengan ikon & tombol View All ↗ */}
      <div className="grid gap-3.5 lg:grid-cols-2">
        {/* Last Transactions */}
        <Card className="flex flex-col justify-between p-4 sm:p-5">
          <div>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Last Transactions</h3>
              <Link
                href="/transactions"
                className="inline-flex items-center gap-1 text-xs font-semibold text-blue-400 hover:text-blue-300"
              >
                <span>View All</span>
                <span>↗</span>
              </Link>
            </div>

            <ul className="mt-3 space-y-2">
              {filteredTxns.slice(0, 6).map((t) => {
                const isIncome = t.kind === "income";
                const isDebt = Boolean(t.liability_id);
                const isPending = t.payment_status === "belum_reimburse";
                return (
                  <li
                    key={t.id}
                    className="flex items-center justify-between gap-2.5 rounded-2xl border border-white/[0.07] bg-white/[0.03] px-3 py-2.5 transition hover:bg-white/[0.06]"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[10px] font-black ${
                          isIncome
                            ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/30"
                            : isDebt
                            ? "bg-blue-500/20 text-blue-300 ring-1 ring-blue-400/30"
                            : isPending
                            ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/30"
                            : "bg-rose-500/20 text-rose-300 ring-1 ring-rose-400/30"
                        }`}
                      >
                        {isIncome ? "IN" : isDebt ? "CIC" : "OUT"}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-white">{t.description}</p>
                        <p className="truncate text-[11px] text-slate-400">
                          {formatDateID(t.txn_date)} · {t.brands?.name ?? "Vektora"} · {t.category ?? "Operasional"}
                        </p>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <p
                        className={`text-xs font-bold ${
                          isIncome ? "text-emerald-300" : isPending ? "text-amber-300" : "text-white"
                        }`}
                      >
                        {isIncome ? "+" : "−"}
                        {formatIDR(t.amount)}
                      </p>
                      <span
                        className={`text-[10px] font-medium ${
                          isPending ? "text-amber-300" : isDebt ? "text-blue-300" : "text-slate-400"
                        }`}
                      >
                        {isPending ? "Belum reimburse" : isDebt ? "Cicilan hutang" : "Sudah dibayar"}
                      </span>
                    </div>
                  </li>
                );
              })}
              {filteredTxns.length === 0 && (
                <li className="rounded-2xl border border-white/5 bg-white/[0.02] py-6 text-center text-xs text-slate-400">
                  Belum ada transaksi tercatat.
                </li>
              )}
            </ul>
          </div>
        </Card>

        {/* Kolom Kanan: Belum Reimburse & Pembagian Fee */}
        <div className="space-y-3.5">
          {/* Belum Reimburse */}
          <Card className="p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Antrean Reimburse · <span className="text-amber-300">{formatIDR(sum.belumReimburse)}</span>
                </h3>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Dicatat tetapi belum mengurangi saldo sampai ditandai Sudah dibayar.
                </p>
              </div>
              <Link
                href="/transactions?status=belum_reimburse"
                className="shrink-0 rounded-xl border border-amber-400/30 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
              >
                Kelola ↗
              </Link>
            </div>
            <ul className="mt-2.5 space-y-1.5">
              {belumList.length === 0 && (
                <li className="rounded-xl bg-white/[0.03] px-3 py-2 text-xs text-slate-400">
                  Tidak ada tunggakan reimburse. Semua pengeluaran sudah dibayar.
                </li>
              )}
              {belumList.slice(0, 4).map((t) => (
                <li
                  key={t.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-white/5 bg-white/[0.03] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-slate-100">{t.description}</p>
                    <p className="text-[10px] text-slate-400">
                      {formatDateID(t.txn_date)} · {t.brands?.name}
                    </p>
                  </div>
                  <span className="shrink-0 font-bold text-amber-300">{formatIDR(t.amount)}</span>
                </li>
              ))}
            </ul>
          </Card>

          {/* Pembagian Fee Per Brand */}
          <Card className="p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-white">Pembagian Fee</h3>
                  {activeSplit && (
                    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-blue-500/20 px-3 py-1 text-[10px] font-semibold leading-none text-blue-200 ring-1 ring-blue-400/30">
                      {brands.find((b) => b.id === activeSplit.brand_id)?.name ?? "—"} ·{" "}
                      {activeSplit.dividend_pct}/{activeSplit.management_fee_pct}/{activeSplit.retained_pct}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Laba bersih brand ini: <b className="text-white">{formatIDR(activeSplitNet)}</b> (dihitung per brand)
                </p>
              </div>
              <Link
                href="/fee-split"
                className="shrink-0 text-xs font-semibold text-blue-400 hover:text-blue-300"
              >
                Detail ↗
              </Link>
            </div>

            {activeSplitNet <= 0 && (
              <p className="mt-2.5 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                Laba brand ini masih ≤ Rp0 — semua distribusi dividen &amp; fee otomatis Rp0.
              </p>
            )}

            {fee ? (
              <div className="mt-2.5 grid grid-cols-3 gap-2">
                <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-2.5">
                  <p className="text-[10px] text-blue-200/75">Dividen ({activeSplit?.dividend_pct}%)</p>
                  <p className="mt-1 text-xs font-bold text-white sm:text-sm">{formatIDR(fee.dividend)}</p>
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-2.5">
                  <p className="text-[10px] text-blue-200/75">Mgmt Fee ({activeSplit?.management_fee_pct}%)</p>
                  <p className="mt-1 text-xs font-bold text-white sm:text-sm">{formatIDR(fee.managementFee)}</p>
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-2.5">
                  <p className="text-[10px] text-blue-200/75">Ditahan ({activeSplit?.retained_pct}%)</p>
                  <p className="mt-1 text-xs font-bold text-white sm:text-sm">{formatIDR(fee.retained)}</p>
                </div>
              </div>
            ) : (
              <p className="mt-2.5 text-xs text-slate-400">Belum ada konfigurasi fee split untuk brand ini.</p>
            )}
          </Card>
        </div>
      </div>

      <p className="text-center text-[11px] text-slate-500">
        Sinkronisasi terakhir: {lastLoadedAt ? lastLoadedAt.toLocaleString("id-ID") : "—"} · {txns.length} transaksi
        dimuat
      </p>

      <ShareSummaryModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        brands={brands}
        txns={txns}
        assets={assets}
        liabilities={liabilities}
        feeSplits={feeSplits}
        profiles={profiles}
        initialBrandId={brandId}
      />
    </div>
  );
}


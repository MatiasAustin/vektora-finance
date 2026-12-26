"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getSupabase, isSupabaseConfigured } from "@/lib/supabase";
import {
  accumulateDividendAccruals,
  aggregateFeeSplitByPerson,
  computeFeeSplit,
  findClosedPeriodForDate,
  latestFeeSplitsByBrand,
  summarize,
} from "@/lib/types";
import type {
  BookClosingFeeSnapshot,
  BookClosingRow,
  Brand,
  DividendAccrual,
  DividendPayout,
  FeeSplitRow,
  PersonPayoutSummary,
  Profile,
  TransactionRow,
} from "@/lib/types";
import { formatDateID, formatIDR, printWithTitle } from "@/lib/format";
import { AccessDenied, BrandSelect, Card, EmptySupabase, ReadOnlyNotice } from "@/components/ui";
import { PeriodFilterBar } from "@/components/PeriodFilterBar";
import {
  createDefaultPeriodFilter,
  filterTransactionsByPeriod,
  getPeriodRange,
  resolveSelectedClosing,
  type PeriodFilterState,
} from "@/lib/period";
import { canEdit, canEditFeeSplit, canViewOperations, ROLE_LABELS, useAuth } from "@/lib/auth";
import { useBrandsChannels } from "@/lib/useData";
import { getBrandLogo } from "@/lib/brandLogo";

type RecipientDraft = {
  name: string;
  pct: number;
  employee_id: string | null;
  profile_id: string | null;
};

type SplitPctDraft = {
  dividend_pct: number;
  management_fee_pct: number;
  retained_pct: number;
};

export default function FeeSplitPage() {
  const { role, profile, loading: authLoading } = useAuth();
  const { brands } = useBrandsChannels();
  const [splits, setSplits] = useState<FeeSplitRow[]>([]);
  const [txns, setTxns] = useState<TransactionRow[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [closings, setClosings] = useState<BookClosingRow[]>([]);
  const [brandId, setBrandId] = useState("all");
  const [periodFilter, setPeriodFilter] = useState<PeriodFilterState>(() =>
    createDefaultPeriodFilter("all")
  );
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState("");
  const [payingKey, setPayingKey] = useState<string | null>(null);
  const [payModalPerson, setPayModalPerson] = useState<PersonPayoutSummary | null>(null);
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [payMethod, setPayMethod] = useState("Transfer");
  const [drafts, setDrafts] = useState<Record<string, { dividend: RecipientDraft[]; fee: RecipientDraft[] }>>({});
  const [pctDrafts, setPctDrafts] = useState<Record<string, SplitPctDraft>>({});
  const [year, setYear] = useState(2026);
  const [yearTxns, setYearTxns] = useState<TransactionRow[]>([]);
  const [payouts, setPayouts] = useState<DividendPayout[]>([]);
  const [accruals, setAccruals] = useState<DividendAccrual[]>([]);
  const [disbursingBrandId, setDisbursingBrandId] = useState<string | null>(null);
  const [divMsg, setDivMsg] = useState("");
  const [selectedPayout, setSelectedPayout] = useState<DividendPayout | null>(null);
  const [sendVia, setSendVia] = useState<"whatsapp" | "email" | "langsung">("whatsapp");
  const [personSlip, setPersonSlip] = useState<{
    personKey: string;
    scopeBrandId: string;
    includeDividend: boolean;
  } | null>(null);
  const [slipPeriodMode, setSlipPeriodMode] = useState<"all" | "month">("all");
  const [feeSlipMonth, setFeeSlipMonth] = useState(new Date().toISOString().slice(0, 7));
  const [monthTxns, setMonthTxns] = useState<TransactionRow[]>([]);

  async function load() {
    const sb = getSupabase();
    if (!sb) return setLoading(false);
    const [f, t, p, bc] = await Promise.all([
      sb.from("fee_splits").select("*, brands(name)").order("effective_from", { ascending: false }),
      sb.from("transactions").select("*").order("txn_date", { ascending: false }).limit(5000),
      sb.from("profiles").select("*").eq("active", true).order("full_name"),
      sb.from("book_closings").select("*, brands(name)").order("period", { ascending: false }),
    ]);
    if (f.data) setSplits(latestFeeSplitsByBrand(f.data as FeeSplitRow[]));
    if (t.data) setTxns(t.data as TransactionRow[]);
    if (p.data) setProfiles(p.data as Profile[]);
    if (bc.data) setClosings(bc.data as BookClosingRow[]);
    setLoading(false);
  }
  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    const d: Record<string, { dividend: RecipientDraft[]; fee: RecipientDraft[] }> = {};
    const p: Record<string, SplitPctDraft> = {};
    for (const s of splits) {
      d[s.id] = {
        dividend: (s.dividend_recipients ?? []).map((r) => ({
          name: r.name,
          pct: r.pct_of_dividend,
          employee_id: r.employee_id ?? null,
          profile_id: r.profile_id ?? null,
        })),
        fee: (s.management_fee_recipients ?? []).map((r) => ({
          name: r.name,
          pct: r.pct_of_fee,
          employee_id: r.employee_id ?? null,
          profile_id: r.profile_id ?? null,
        })),
      };
      p[s.id] = {
        dividend_pct: Number(s.dividend_pct) || 0,
        management_fee_pct: Number(s.management_fee_pct) || 0,
        retained_pct: Number(s.retained_pct) || 0,
      };
    }
    setDrafts(d);
    setPctDrafts(p);
  }, [splits]);

  async function loadAnnual(y: number) {
    const sb = getSupabase();
    if (!sb) return;
    const [t, p, accRes] = await Promise.all([
      sb.from("transactions").select("*").gte("txn_date", `${y}-01-01`).lte("txn_date", `${y}-12-31`).limit(5000),
      sb
        .from("dividend_payouts")
        .select("*, brands(name)")
        .eq("year", y)
        .order("brand_id")
        .order("recipient_name"),
      fetch(`/api/dividends/accruals?fiscalYear=${y}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { accruals: [] }))
        .catch(() => ({ accruals: [] })),
    ]);
    if (t.data) setYearTxns(t.data as TransactionRow[]);
    if (p.data) setPayouts(p.data as DividendPayout[]);
    setAccruals(Array.isArray(accRes?.accruals) ? (accRes.accruals as DividendAccrual[]) : []);
  }
  useEffect(() => {
    loadAnnual(year);
  }, [year]);

  async function disburseAnnual(targetBrandId: string, brandName: string, totalTercatat: number) {
    if (!editable || totalTercatat <= 0) return;
    if (
      !confirm(
        `Cairkan seluruh dividen tahun ${year} untuk ${brandName} sebesar ${formatIDR(totalTercatat)}?\n\nSemua accrual dividen berstatus "tercatat" di tahun ${year} akan ditandai "cair" dan 1 transaksi pengeluaran Dividen akan dicatat.`
      )
    ) {
      return;
    }
    setDisbursingBrandId(targetBrandId);
    setDivMsg("");
    try {
      const res = await fetch("/api/dividends/accruals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "disburse_year", brandId: targetBrandId, fiscalYear: year }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string; disbursedCount?: number; totalAmount?: number };
      if (!res.ok) {
        setDivMsg("Gagal mencairkan dividen: " + (json.error || `HTTP ${res.status}`));
        return;
      }
      setDivMsg(
        `Dividen tahun ${year} (${brandName}) berhasil dicairkan: ${formatIDR(json.totalAmount ?? totalTercatat)} (${json.disbursedCount ?? 0} accrual ditandai cair).`
      );
      await Promise.all([loadAnnual(year), load()]);
    } finally {
      setDisbursingBrandId(null);
    }
  }

  const [emailSlipBusy, setEmailSlipBusy] = useState<string | null>(null);
  const [emailSlipMsg, setEmailSlipMsg] = useState("");

  async function sendFeeSlipEmail(opts: { memberKey?: string; profileId?: string | null; sendAll?: boolean }) {
    if (!editable) return;
    setEmailSlipBusy(opts.sendAll ? "all" : opts.memberKey ?? "one");
    setEmailSlipMsg("");
    try {
      const range = getPeriodRange(periodFilter, closings, brandId);
      const startDate = range.start;
      const endDate = range.end;
      const res = await fetch("/api/slips/send-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "management_fee",
          brandId,
          startDate,
          endDate,
          profileId: opts.profileId ?? undefined,
          memberKey: opts.memberKey,
          sendAll: opts.sendAll,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        sent?: { name: string; email: string }[];
        failed?: { name: string; email: string; reason?: string }[];
        skipped?: { name: string; reason?: string }[];
      };
      if (!res.ok) {
        setEmailSlipMsg(`Gagal kirim slip: ${json.error || `HTTP ${res.status}`}`);
        return;
      }
      const sentNames = (json.sent ?? []).map((x) => `${x.name} (${x.email})`).join(", ");
      const skipNames = (json.skipped ?? []).map((x) => `${x.name}: ${x.reason}`).join("; ");
      const failNames = (json.failed ?? []).map((x) => `${x.name}: ${x.reason}`).join("; ");
      const parts: string[] = [];
      if (sentNames) parts.push(`Terkirim: ${sentNames}`);
      if (skipNames) parts.push(`Dilewati: ${skipNames}`);
      if (failNames) parts.push(`Gagal: ${failNames}`);
      setEmailSlipMsg(parts.join(" | ") || "Tidak ada slip yang dikirim.");
    } finally {
      setEmailSlipBusy(null);
    }
  }

  const activeBrandIds = useMemo(() => new Set(brands.filter((b) => b.is_active).map((b) => b.id)), [brands]);
  const visibleSplits = useMemo(
    () =>
      splits.filter(
        (s) =>
          (activeBrandIds.size === 0 || activeBrandIds.has(s.brand_id)) &&
          (brandId === "all" || s.brand_id === brandId)
      ),
    [splits, activeBrandIds, brandId]
  );
  const brandsWithoutSplit = useMemo(() => {
    const hasSplit = new Set(splits.map((s) => s.brand_id));
    return brands.filter(
      (b) => b.is_active && !hasSplit.has(b.id) && (brandId === "all" || b.id === brandId)
    );
  }, [brands, splits, brandId]);

  const periodTxns = useMemo(
    () => filterTransactionsByPeriod(txns, periodFilter, closings, brandId),
    [txns, periodFilter, closings, brandId]
  );

  const brandSum = useMemo(
    () => (bid: string) => summarize(periodTxns.filter((t) => t.brand_id === bid)),
    [periodTxns]
  );
  const totalNet = useMemo(
    () => visibleSplits.reduce((s, sp) => s + brandSum(sp.brand_id).operatingProfit, 0),
    [visibleSplits, brandSum]
  );

  const perPersonTotals = useMemo(() => {
    const profileById = new Map(profiles.map((p) => [p.id, p]));

    function resolveSnapshotProfileId(roleName: string, sp: FeeSplitRow): string | null {
      const clean = roleName.trim().toLowerCase();
      const matched = (sp.management_fee_recipients ?? []).find(
        (r) => r.name.trim().toLowerCase() === clean
      );
      if (matched?.profile_id) return matched.profile_id;

      // Historical role mapping (e.g. Operasional 1 = Dirut/Matias, Operasional 2 = DirOps/Januar)
      if (clean === "operasional 1") {
        const dirut = (sp.management_fee_recipients ?? []).find((r) =>
          r.name.toLowerCase().includes("direktur utama")
        );
        if (dirut?.profile_id) return dirut.profile_id;
      }
      if (clean === "operasional 2") {
        const dirops = (sp.management_fee_recipients ?? []).find((r) =>
          r.name.toLowerCase().includes("direktur operasional")
        );
        if (dirops?.profile_id) return dirops.profile_id;
      }

      for (const p of profiles) {
        const firstName = (p.full_name ?? "").trim().toLowerCase().split(" ")[0];
        if (firstName && firstName.length >= 3 && clean.includes(firstName)) {
          return p.id;
        }
      }
      return null;
    }

    const byPerson = new Map<string, PersonPayoutSummary>();
    function addRole(
      profileId: string | null,
      roleName: string,
      bId: string,
      bName: string,
      pct: number,
      amount: number
    ) {
      const cleanName = roleName.trim() || "Tanpa Nama";
      const linked = profileId ? profileById.get(profileId) : undefined;
      const key = profileId ? `profile:${profileId}` : `name:${cleanName.toLowerCase()}`;
      const displayName = linked ? linked.full_name ?? linked.email ?? cleanName : cleanName;

      let entry = byPerson.get(key);
      if (!entry) {
        entry = {
          key,
          profileId: profileId ?? null,
          displayName,
          managementFeeTotal: 0,
          dividendTotal: 0,
          totalAmount: 0,
          roles: [],
        };
        byPerson.set(key, entry);
      }
      entry.managementFeeTotal += amount;
      entry.totalAmount += amount;
      entry.roles.push({
        brandId: bId,
        brandName: bName,
        kind: "management_fee",
        roleName: cleanName,
        pct,
        amount,
      });
    }

    if (periodFilter.mode === "closing" || periodFilter.mode === "all") {
      for (const sp of visibleSplits) {
        const bName = brands.find((b) => b.id === sp.brand_id)?.name ?? sp.brands?.name ?? "Brand";
        const brandClosings = closings.filter((c) => c.brand_id === sp.brand_id);

        if (periodFilter.mode === "closing") {
          const selectedClosing = resolveSelectedClosing(periodFilter, brandClosings, sp.brand_id);
          const snap = (selectedClosing?.fee_split_snapshot || {}) as Partial<BookClosingFeeSnapshot>;
          if (selectedClosing && Array.isArray(snap.feeBreakdown) && snap.feeBreakdown.length > 0) {
            for (const m of snap.feeBreakdown) {
              addRole(resolveSnapshotProfileId(m.name, sp), m.name, sp.brand_id, bName, m.pct, m.amount);
            }
            continue;
          }
        } else {
          // Mode "all": gabungkan snapshot dari semua tutup buku + transaksi terbuka (belum tutup buku)
          for (const c of brandClosings) {
            const snap = (c.fee_split_snapshot || {}) as Partial<BookClosingFeeSnapshot>;
            if (Array.isArray(snap.feeBreakdown) && snap.feeBreakdown.length > 0) {
              for (const m of snap.feeBreakdown) {
                addRole(resolveSnapshotProfileId(m.name, sp), m.name, sp.brand_id, bName, m.pct, m.amount);
              }
            }
          }
          const openTxns = txns.filter(
            (t) => t.brand_id === sp.brand_id && !findClosedPeriodForDate(brandClosings, sp.brand_id, t.txn_date)
          );
          const openNP = summarize(openTxns).operatingProfit;
          if (openNP > 0) {
            const openFee = computeFeeSplit(openNP, sp);
            for (const r of openFee.feeBreakdown) {
              addRole(r.profile_id ?? null, r.name, sp.brand_id, bName, r.pct, r.amount);
            }
          }
          continue;
        }

        // Fallback jika belum ada snapshot
        const fallbackFee = computeFeeSplit(brandSum(sp.brand_id).operatingProfit, sp);
        for (const r of fallbackFee.feeBreakdown) {
          addRole(r.profile_id ?? null, r.name, sp.brand_id, bName, r.pct, r.amount);
        }
      }

      return Array.from(byPerson.values()).sort((a, b) => b.totalAmount - a.totalAmount);
    }

    const items = visibleSplits.map((sp) => ({
      brandName: brands.find((b) => b.id === sp.brand_id)?.name ?? sp.brands?.name ?? "Brand",
      netProfit: brandSum(sp.brand_id).operatingProfit,
      split: sp,
    }));
    return aggregateFeeSplitByPerson(items, profiles);
  }, [visibleSplits, brands, brandSum, profiles, periodFilter, closings, txns]);

  // Total Management Fee yang sudah dibayar per (brand_id, personKey)
  const paidFeeByBrandPerson = useMemo(() => {
    const m = new Map<string, number>();

    function isMgmtFeeExpense(t: TransactionRow): boolean {
      if (t.kind !== "expense" || t.payment_status !== "sudah_dibayar" || t.liability_id) return false;
      const cat = (t.category ?? "").trim().toLowerCase();
      if (cat === "management fee") return true;
      if (cat === "dividen") return false;
      const ref = (t.ref ?? "").trim().toUpperCase();
      if (ref.startsWith("MFEE|")) return true;
      if (ref.startsWith("DIV|")) return false;
      return /\b(management\s*fee|mgmt\s*fee)\b/i.test(t.description ?? "");
    }

    function resolvePersonKey(t: TransactionRow): string | null {
      if (t.ref?.startsWith("MFEE|")) return t.ref.slice(5);
      const desc = (t.description ?? "").trim();
      const afterColon = desc.includes(":") ? desc.split(":").slice(1).join(":").trim() : desc;
      const nameOnly = afterColon.split("(")[0].trim().toLowerCase();
      for (const p of perPersonTotals) {
        const disp = p.displayName.trim().toLowerCase();
        if (nameOnly && (disp === nameOnly || disp.includes(`(${nameOnly})`) || nameOnly.includes(disp))) {
          return p.key;
        }
        if (p.roles.some((r) => r.roleName.trim().toLowerCase() === afterColon.toLowerCase())) {
          return p.key;
        }
      }
      return null;
    }

    let sourceTxns = periodTxns;
    if (periodFilter.mode === "closing") {
      const selectedClosing = resolveSelectedClosing(periodFilter, closings, brandId);
      if (selectedClosing) {
        const brandClosingsAsc = closings
          .filter((c) => c.brand_id === selectedClosing.brand_id)
          .slice()
          .sort((a, b) => a.cutoff_date.localeCompare(b.cutoff_date));
        const idx = brandClosingsAsc.findIndex((c) => c.id === selectedClosing.id);
        const nextClosing = idx >= 0 && idx + 1 < brandClosingsAsc.length ? brandClosingsAsc[idx + 1] : null;
        const hasPrevClosing = idx > 0;
        const start =
          selectedClosing.start_date ||
          (/^\d{4}-\d{2}$/.test(selectedClosing.period)
            ? `${selectedClosing.period}-01`
            : selectedClosing.cutoff_date);

        sourceTxns = txns.filter((t) => {
          if (t.brand_id !== selectedClosing.brand_id) return false;
          if (!isMgmtFeeExpense(t)) return false;
          if (t.txn_date > selectedClosing.cutoff_date) {
            return !nextClosing || t.txn_date <= nextClosing.cutoff_date;
          }
          if (!hasPrevClosing && t.txn_date >= start && t.txn_date <= selectedClosing.cutoff_date) {
            return true;
          }
          return false;
        });
      }
    }

    for (const t of sourceTxns) {
      if (!isMgmtFeeExpense(t)) continue;
      const pKey = resolvePersonKey(t);
      if (!pKey) continue;
      const key = `${t.brand_id}|${pKey}`;
      m.set(key, (m.get(key) ?? 0) + t.amount);
    }
    return m;
  }, [periodTxns, periodFilter, closings, brandId, txns, perPersonTotals]);

  function getPersonFeeStatus(p: PersonPayoutSummary) {
    const byBrand = new Map<string, { brandId: string; brandName: string; amount: number; roles: string[] }>();
    for (const r of p.roles) {
      if (r.kind !== "management_fee") continue;
      const cur = byBrand.get(r.brandId) ?? {
        brandId: r.brandId,
        brandName: r.brandName,
        amount: 0,
        roles: [],
      };
      cur.amount += r.amount;
      cur.roles.push(r.roleName);
      byBrand.set(r.brandId, cur);
    }
    let alreadyPaid = 0;
    let remaining = 0;
    const brandBreakdown: {
      brandId: string;
      brandName: string;
      total: number;
      paid: number;
      remaining: number;
      roles: string[];
    }[] = [];
    for (const entry of byBrand.values()) {
      const paid = paidFeeByBrandPerson.get(`${entry.brandId}|${p.key}`) ?? 0;
      const rem = Math.max(0, entry.amount - paid);
      alreadyPaid += Math.min(paid, entry.amount);
      remaining += rem;
      brandBreakdown.push({
        brandId: entry.brandId,
        brandName: entry.brandName,
        total: entry.amount,
        paid,
        remaining: rem,
        roles: entry.roles,
      });
    }
    return { alreadyPaid, remaining, brandBreakdown };
  }

  function openPayModal(p: PersonPayoutSummary) {
    if (!editable || payingKey) return;
    const { remaining } = getPersonFeeStatus(p);
    if (remaining <= 0) return;
    setPayDate(new Date().toISOString().slice(0, 10));
    setPayMethod("Transfer");
    setPayModalPerson(p);
  }

  async function confirmPayPersonFee() {
    if (!editable || payingKey || !payModalPerson) return;
    const p = payModalPerson;
    const { remaining, brandBreakdown } = getPersonFeeStatus(p);
    const toPay = brandBreakdown.filter((b) => b.remaining > 0);
    if (remaining <= 0 || toPay.length === 0) {
      setPayModalPerson(null);
      return;
    }

    const sb = getSupabase();
    if (!sb) return;
    setPayingKey(p.key);
    setMsg("");

    const txnDate = payDate || new Date().toISOString().slice(0, 10);
    const rows = toPay.map((b) => ({
      brand_id: b.brandId,
      channel_id: null,
      kind: "expense",
      txn_date: txnDate,
      description: `Management Fee: ${p.displayName} (${b.roles.join(", ")})`,
      category: "Management Fee",
      amount: b.remaining,
      payment_method: payMethod || "Transfer",
      ref: `MFEE|${p.key}`,
      notes: "Pembayaran Management Fee dari halaman Pembagian Fee",
      payment_status: "sudah_dibayar",
      reimbursed_at: null,
      liability_id: null,
    }));

    const { error } = await sb.from("transactions").insert(rows);
    setPayingKey(null);
    if (error) {
      setMsg("Gagal mencatat pembayaran fee: " + error.message);
      return;
    }
    setPayModalPerson(null);
    setMsg(
      `Management Fee untuk ${p.displayName} sebesar ${formatIDR(
        remaining
      )} berhasil dibayar (Paid). Saldo kas otomatis berkurang.`
    );
    await load();
  }

  async function createDefaultSplit(b: Brand) {
    if (!canEditFeeSplit(role)) return;
    const sb = getSupabase();
    if (!sb) return;
    const { error } = await sb.from("fee_splits").insert({
      brand_id: b.id,
      dividend_pct: 20,
      management_fee_pct: 55,
      retained_pct: 25,
      dividend_recipients: [],
      management_fee_recipients: [],
      effective_from: new Date().toISOString().slice(0, 10),
    });
    if (error) setMsg("Gagal buat konfigurasi fee split: " + error.message);
    else {
      setMsg(`Konfigurasi fee split default (20/55/25) untuk ${b.name} dibuat.`);
      load();
    }
  }

  const profileById = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);
  function profileDisplayName(id: string | null | undefined): string {
    if (!id) return "";
    const p = profileById.get(id);
    return p ? p.full_name ?? p.email ?? "" : "";
  }
  function recipientLabel(name: string, profile_id?: string | null): string {
    const person = profileDisplayName(profile_id);
    if (!person) return name;
    if (name.toLowerCase().includes(person.toLowerCase().split(" ")[0])) return name;
    return `${name} — ${person}`;
  }
  function pickProfileForDraft(
    splitId: string,
    kind: "dividend" | "fee",
    idx: number,
    profileId: string
  ) {
    const p = profileId ? profileById.get(profileId) : undefined;
    updateDraft(splitId, kind, idx, {
      profile_id: profileId || null,
      employee_id: p?.employee_id ?? null,
    });
  }

  const payoutLabel = useMemo(() => {
    if (!selectedPayout) return "";
    const split = splits.find((s) => s.brand_id === selectedPayout.brand_id);
    const rec = split?.dividend_recipients?.find((r) => r.name === selectedPayout.recipient_name);
    return recipientLabel(selectedPayout.recipient_name, rec?.profile_id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPayout, splits, profileById]);

  const editable = canEdit(role, profile);
  const annualSum = useMemo(
    () => (bid: string) => summarize(yearTxns.filter((t) => t.brand_id === bid)),
    [yearTxns]
  );
  const annualFee = useMemo(
    () => (s: FeeSplitRow) => computeFeeSplit(annualSum(s.brand_id).operatingProfit, s),
    [annualSum]
  );
  const payoutsFor = useMemo(
    () => (bid: string) => payouts.filter((p) => p.brand_id === bid),
    [payouts]
  );

  async function togglePayout(p: DividendPayout) {
    if (!editable) return;
    const sb = getSupabase();
    if (!sb) return;
    const paid = p.status !== "sudah_dibayar";
    const { error } = await sb
      .from("dividend_payouts")
      .update({
        status: paid ? "sudah_dibayar" : "belum_dibayar",
        paid_at: paid ? new Date().toISOString() : null,
      })
      .eq("id", p.id);
    if (error) setDivMsg("Gagal ubah status: " + error.message);
    else loadAnnual(year);
  }

  async function updatePayout(p: DividendPayout, patch: Partial<DividendPayout>) {
    if (!editable) return;
    const sb = getSupabase();
    if (!sb) return;
    const { error } = await sb.from("dividend_payouts").update(patch).eq("id", p.id);
    if (error) setDivMsg("Gagal simpan: " + error.message);
    else {
      setSelectedPayout((cur) => (cur && cur.id === p.id ? { ...cur, ...patch } : cur));
      loadAnnual(year);
    }
  }

  function waLinkDiv(p: DividendPayout): string {
    const text = `Slip Dividen — PT Vektora Teknologi Nusantara\n${
      payoutLabel || p.recipient_name
    } · ${p.brands?.name ?? ""}\nTahun: ${p.year}\nBagian dividen: ${p.pct_of_dividend}% = ${formatIDR(
      p.amount
    )}\nStatus: ${p.status === "sudah_dibayar" ? "Sudah dibayar" : "Belum dibayar"}`;
    return `https://wa.me/?text=${encodeURIComponent(text)}`;
  }

  useEffect(() => {
    if (!personSlip || slipPeriodMode !== "month") {
      setMonthTxns([]);
      return;
    }
    let cancelled = false;
    setMonthTxns([]);
    const sb = getSupabase();
    if (!sb) return;
    const [y, m] = feeSlipMonth.split("-").map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    let q = sb
      .from("transactions")
      .select("*")
      .gte("txn_date", `${feeSlipMonth}-01`)
      .lte("txn_date", `${feeSlipMonth}-${String(lastDay).padStart(2, "0")}`)
      .limit(5000);
    if (personSlip.scopeBrandId !== "all") {
      q = q.eq("brand_id", personSlip.scopeBrandId);
    }
    q.then(({ data }) => {
      if (!cancelled && data) setMonthTxns(data as TransactionRow[]);
    });
    return () => {
      cancelled = true;
    };
  }, [personSlip, slipPeriodMode, feeSlipMonth]);

  const personSlipData = useMemo(() => {
    if (!personSlip) return null;
    const targetSplits =
      personSlip.scopeBrandId === "all"
        ? visibleSplits
        : visibleSplits.filter((s) => s.brand_id === personSlip.scopeBrandId);
    const sourceTxns = slipPeriodMode === "all" ? txns : monthTxns;
    const items = targetSplits.map((sp) => ({
      brandName: brands.find((b) => b.id === sp.brand_id)?.name ?? sp.brands?.name ?? "Brand",
      netProfit: summarize(sourceTxns.filter((t) => t.brand_id === sp.brand_id)).operatingProfit,
      split: sp,
    }));
    const person = aggregateFeeSplitByPerson(items, profiles).find(
      (p) => p.key === personSlip.personKey
    );
    if (!person) return null;
    const feeRoles = person.roles.filter((r) => r.kind === "management_fee");
    const divRoles = person.roles.filter((r) => r.kind === "dividend");
    const shownFeeRoles = feeRoles;
    const shownDivRoles = personSlip.includeDividend ? divRoles : [];
    const totalAmount =
      shownFeeRoles.reduce((s, r) => s + r.amount, 0) +
      shownDivRoles.reduce((s, r) => s + r.amount, 0);
    const scopeBrand =
      personSlip.scopeBrandId === "all"
        ? null
        : brands.find((b) => b.id === personSlip.scopeBrandId) ?? null;
    return {
      person,
      feeRoles: shownFeeRoles,
      divRoles: shownDivRoles,
      hasDividendRoles: divRoles.length > 0,
      hasFeeRoles: feeRoles.length > 0,
      totalAmount,
      scopeBrand,
      periodLabel: slipPeriodMode === "all" ? "Kumulatif (Semua Data)" : `Bulan ${feeSlipMonth}`,
    };
  }, [personSlip, slipPeriodMode, feeSlipMonth, visibleSplits, txns, monthTxns, brands, profiles]);

  function waLinkPersonSlip(): string {
    if (!personSlipData) return "";
    const { person, feeRoles, divRoles, totalAmount, scopeBrand, periodLabel } = personSlipData;
    const title =
      feeRoles.length > 0 && divRoles.length > 0
        ? "SLIP MANAGEMENT FEE & DIVIDEN"
        : divRoles.length > 0
        ? "SLIP DIVIDEN"
        : "SLIP MANAGEMENT FEE";
    const lines: string[] = [
      `*${title} — PT VEKTORA*`,
      `Penerima: *${person.displayName}*`,
      `Brand: ${scopeBrand ? scopeBrand.name : "Semua Brand"}`,
      `Periode: ${periodLabel}`,
      "",
    ];
    if (feeRoles.length > 0) {
      lines.push("*Rincian Management Fee:*");
      for (const r of feeRoles) {
        lines.push(
          `• ${r.roleName}${!scopeBrand ? ` (${r.brandName})` : ""} — ${r.pct}% pool: ${formatIDR(r.amount)}`
        );
      }
    }
    if (divRoles.length > 0) {
      if (feeRoles.length > 0) lines.push("");
      lines.push("*Rincian Dividen:*");
      for (const r of divRoles) {
        lines.push(
          `• ${r.roleName}${!scopeBrand ? ` (${r.brandName})` : ""} — ${r.pct}%: ${formatIDR(r.amount)}`
        );
      }
    }
    lines.push("", `*Total Diterima: ${formatIDR(totalAmount)}*`);
    return `https://wa.me/?text=${encodeURIComponent(lines.join("\n"))}`;
  }

  async function savePct(e: React.FormEvent, split: FeeSplitRow) {
    e.preventDefault();
    if (!canEditFeeSplit(role)) return;
    const sb = getSupabase();
    if (!sb) return;
    const pd = pctDrafts[split.id] ?? {
      dividend_pct: split.dividend_pct,
      management_fee_pct: split.management_fee_pct,
      retained_pct: split.retained_pct,
    };
    const totalPct =
      Number(pd.dividend_pct) + Number(pd.management_fee_pct) + Number(pd.retained_pct);
    if (Math.round(totalPct * 100) !== 10000) {
      setMsg(`Total persentase saat ini ${totalPct}%, harus tepat 100%.`);
      return;
    }
    const { error } = await sb
      .from("fee_splits")
      .update({
        dividend_pct: Number(pd.dividend_pct),
        management_fee_pct: Number(pd.management_fee_pct),
        retained_pct: Number(pd.retained_pct),
      })
      .eq("id", split.id);
    if (error) setMsg("Gagal simpan: " + error.message);
    else {
      setMsg(`Rasio pembagian fee ${split.brands?.name ?? ""} berhasil disimpan.`);
      load();
    }
  }

  function draftTotal(list: RecipientDraft[]): number {
    return list.reduce((s, r) => s + (Number(r.pct) || 0), 0);
  }

  async function saveRecipients(split: FeeSplitRow) {
    if (!canEditFeeSplit(role)) return;
    const d = drafts[split.id];
    if (!d) return;
    const divTotal = draftTotal(d.dividend);
    const feeTotal = draftTotal(d.fee);
    if (d.dividend.length > 0 && Math.round(divTotal * 100) !== 10000) {
      setMsg(
        `Total % penerima dividen ${split.brands?.name ?? ""} = ${divTotal}%, harus tepat 100%.`
      );
      return;
    }
    if (d.fee.length > 0 && Math.round(feeTotal * 100) !== 10000) {
      setMsg(
        `Total % penerima Management Fee ${
          split.brands?.name ?? ""
        } = ${feeTotal}%, harus tepat 100%.`
      );
      return;
    }
    const sb = getSupabase();
    if (!sb) return;
    const { error } = await sb
      .from("fee_splits")
      .update({
        dividend_recipients: d.dividend.map((r) => ({
          name: r.name.trim(),
          pct_of_dividend: Number(r.pct) || 0,
          employee_id: r.employee_id || null,
          profile_id: r.profile_id || null,
        })),
        management_fee_recipients: d.fee.map((r) => ({
          name: r.name.trim(),
          pct_of_fee: Number(r.pct) || 0,
          employee_id: r.employee_id || null,
          profile_id: r.profile_id || null,
        })),
      })
      .eq("id", split.id);
    if (error) setMsg("Gagal simpan penerima: " + error.message);
    else {
      setMsg(`Daftar penerima fee & dividen ${split.brands?.name ?? ""} tersimpan.`);
      load();
    }
  }

  function updateDraft(
    splitId: string,
    kind: "dividend" | "fee",
    idx: number,
    patch: Partial<RecipientDraft>
  ) {
    setDrafts((prev) => {
      const cur = prev[splitId];
      if (!cur) return prev;
      const list = [...cur[kind]];
      list[idx] = { ...list[idx], ...patch };
      return { ...prev, [splitId]: { ...cur, [kind]: list } };
    });
  }

  function addDraftRow(splitId: string, kind: "dividend" | "fee") {
    setDrafts((prev) => {
      const cur = prev[splitId];
      if (!cur) return prev;
      return {
        ...prev,
        [splitId]: {
          ...cur,
          [kind]: [...cur[kind], { name: "", pct: 0, employee_id: null, profile_id: null }],
        },
      };
    });
  }

  function removeDraftRow(splitId: string, kind: "dividend" | "fee", idx: number) {
    setDrafts((prev) => {
      const cur = prev[splitId];
      if (!cur) return prev;
      const list = [...cur[kind]];
      list.splice(idx, 1);
      return { ...prev, [splitId]: { ...cur, [kind]: list } };
    });
  }

  if (!isSupabaseConfigured) return <EmptySupabase />;
  if (loading || authLoading) return <p className="text-blue-200/70">Memuat pembagian fee…</p>;
  if (!canViewOperations(role)) return <AccessDenied />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white sm:text-lg">Pembagian Fee &amp; Dividen</h2>
          <p className="text-[11px] text-blue-200/75">
            Distribusi Laba Bersih per Brand ke Dividen Pemodal, Management Fee, dan Laba Ditahan Perusahaan.
          </p>
        </div>
        <BrandSelect brands={brands} value={brandId} onChange={setBrandId} />
      </div>

      <PeriodFilterBar
        value={periodFilter}
        onChange={setPeriodFilter}
        closings={closings}
        brandId={brandId}
      />

      {/* Ringkasan Laba Per Brand */}
      <Card>
        <p className="text-xs text-blue-100/80">
          Laba bersih dihitung <b className="text-white">terpisah per brand</b> (Income − Pengeluaran OPEX Lunas − Bayar
          Hutang; Belum reimburse tidak mengurangi laba). <b className="text-amber-200">Bila laba ≤ Rp0, distribusi otomatis Rp0.</b>
        </p>
        <ul className="mt-3 space-y-2 text-xs">
          {visibleSplits.map((s) => {
            const bs = brandSum(s.brand_id);
            return (
              <li
                key={s.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.03] px-3.5 py-2"
              >
                <span className="font-bold text-white">{s.brands?.name}</span>
                <span className="text-xs text-slate-300">
                  Laba Bersih (NP): <b className="text-emerald-300">{formatIDR(bs.operatingProfit)}</b> (Income{" "}
                  {formatIDR(bs.income)} − OPEX {formatIDR(bs.expense)}
                  {bs.debtPaid > 0 ? ` − Bayar Hutang ${formatIDR(bs.debtPaid)}` : ""})
                  {bs.feePaid > 0 ? (
                    <>
                      {" "}· Fee Dibayar: <b className="text-blue-300">{formatIDR(bs.feePaid)}</b> · Sisa Saldo Kas:{" "}
                      <b className="text-white">{formatIDR(bs.net)}</b>
                    </>
                  ) : null}
                </span>
              </li>
            );
          })}
          <li className="flex flex-wrap justify-between gap-2 border-t border-white/10 pt-2 text-xs">
            <span className="text-slate-300">Total Laba Bersih (NP) Brand yang Ditampilkan</span>
            <b className="text-white">{formatIDR(totalNet)}</b>
          </li>
        </ul>
        {brandsWithoutSplit.length > 0 && (
          <div className="mt-3 space-y-2 rounded-2xl border border-amber-400/25 bg-amber-500/10 p-3 text-xs text-amber-100">
            <p className="font-semibold text-amber-200">
              Brand aktif belum punya konfigurasi fee split:
            </p>
            {brandsWithoutSplit.map((b) => {
              const bs = brandSum(b.id);
              return (
                <div key={b.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <b className="text-white">{b.name}</b> — Laba Bersih: {formatIDR(bs.operatingProfit)}
                  </span>
                  {canEditFeeSplit(role) && (
                    <button
                      type="button"
                      onClick={() => createDefaultSplit(b)}
                      className="rounded-xl bg-amber-500/25 px-3 py-1 text-[11px] font-bold text-amber-100 ring-1 ring-amber-400/40 hover:bg-amber-500/40"
                    >
                      + Buat Fee Split Default (20/55/25)
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {msg && (
          <p className="mt-3 rounded-xl border border-blue-400/30 bg-blue-500/15 px-3 py-2 text-xs text-blue-200">
            {msg}
          </p>
        )}
      </Card>

      {/* Total Diterima Per Orang (hanya Management Fee per periode; dividen dicatat terpisah & cair tahunan) */}
      {perPersonTotals.some((p) => p.managementFeeTotal > 0) && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white sm:text-base">Total Diterima Per Orang</h3>
              <p className="text-[11px] text-blue-200/75">
                Akumulasi otomatis Management Fee per profil
                {brandId === "all" ? " (lintas semua brand aktif)" : ""}. Dividen dicatat terpisah dan cair 1x per tahun. Klik <b>Paid</b> untuk mencatat pembayaran &amp;
                mengurangi saldo kas otomatis.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {editable && (
                <button
                  type="button"
                  disabled={emailSlipBusy === "all"}
                  onClick={() => sendFeeSlipEmail({ sendAll: true })}
                  className="rounded-xl bg-blue-600 px-3 py-1.5 text-[11px] font-bold text-white shadow shadow-blue-600/30 hover:bg-blue-500 disabled:opacity-50"
                >
                  {emailSlipBusy === "all" ? "Mengirim…" : "Kirim Semua ke Email Asli"}
                </button>
              )}
              <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-emerald-500/20 px-3 py-1 text-[10px] font-semibold leading-none text-emerald-200 ring-1 ring-emerald-400/30">
                {perPersonTotals.filter((p) => p.managementFeeTotal > 0).length} Penerima
              </span>
            </div>
          </div>
          {emailSlipMsg && (
            <p className="mt-2.5 rounded-xl border border-blue-400/25 bg-blue-500/10 px-3 py-2 text-xs text-blue-100">
              {emailSlipMsg}
            </p>
          )}
          <ul className="mt-3 space-y-2 text-xs">
            {perPersonTotals
              .filter((p) => p.managementFeeTotal > 0)
              .map((p) => {
                const feeRoles = p.roles.filter((r) => r.kind === "management_fee");
                const feeStatus = getPersonFeeStatus(p);
                const isFeeFullyPaid = feeRoles.length > 0 && p.managementFeeTotal > 0 && feeStatus.remaining <= 0;
                return (
                  <li
                    key={p.key}
                    className="rounded-2xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-white">
                          {p.displayName}
                          {feeRoles.length > 1 && (
                            <span className="ml-2 inline-flex items-center rounded-full bg-blue-500/20 px-2 py-0.5 text-[10px] font-semibold text-blue-200">
                              {feeRoles.length} peran
                            </span>
                          )}
                          {isFeeFullyPaid && (
                            <span className="ml-2 inline-flex items-center rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-200 ring-1 ring-emerald-400/30">
                              ✓ Fee Paid
                            </span>
                          )}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {feeRoles
                            .map(
                              (r) =>
                                `${r.roleName}${brandId === "all" ? ` (${r.brandName})` : ""} ${formatIDR(r.amount)}`
                            )
                            .join(" · ")}
                        </p>
                        {feeStatus.alreadyPaid > 0 && (
                          <p className="mt-0.5 text-[11px] text-emerald-300/90">
                            Fee sudah dibayar: <b>{formatIDR(feeStatus.alreadyPaid)}</b>
                            {feeStatus.remaining > 0 ? ` · Sisa belum dibayar: ${formatIDR(feeStatus.remaining)}` : ""}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <div className="text-right">
                          <p className="text-sm font-black text-emerald-300">{formatIDR(p.managementFeeTotal)}</p>
                          <p className="text-[10px] text-slate-400">
                            Mgmt Fee {formatIDR(p.managementFeeTotal)}
                          </p>
                        </div>
                        {editable && feeRoles.length > 0 && feeStatus.remaining > 0 && (
                          <button
                            type="button"
                            disabled={payingKey === p.key}
                            onClick={() => openPayModal(p)}
                            title="Catat pembayaran Management Fee & kurangi saldo kas otomatis"
                            className="rounded-xl bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white shadow shadow-emerald-600/30 transition hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {payingKey === p.key
                              ? "Memproses…"
                              : `Tandai Paid (${formatIDR(feeStatus.remaining)})`}
                          </button>
                        )}
                        {editable && (
                          <button
                            type="button"
                            disabled={emailSlipBusy === p.key}
                            onClick={() => sendFeeSlipEmail({ memberKey: p.key, profileId: p.profileId })}
                            className="rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-bold text-emerald-100 transition hover:bg-emerald-500/30 disabled:opacity-50"
                          >
                            {emailSlipBusy === p.key ? "Mengirim…" : "Kirim Email"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setSlipPeriodMode("all");
                            setPersonSlip({
                              personKey: p.key,
                              scopeBrandId: brandId,
                              includeDividend: false,
                            });
                          }}
                          className="rounded-xl border border-blue-400/35 bg-blue-500/20 px-3 py-1.5 text-[11px] font-bold text-blue-100 transition hover:bg-blue-500/35 hover:text-white"
                        >
                          Cetak Slip
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
          </ul>
        </Card>
      )}

      {/* Kartu Konfigurasi & Rincian per Brand */}
      {visibleSplits.map((s) => {
        const bs = brandSum(s.brand_id);
        const closingSnapClosing =
          periodFilter.mode === "closing"
            ? resolveSelectedClosing(
                periodFilter,
                closings.filter((c) => c.brand_id === s.brand_id),
                s.brand_id
              )
            : undefined;
        const closingSnap = (closingSnapClosing?.fee_split_snapshot || {}) as Partial<BookClosingFeeSnapshot>;
        const hasClosingSnap =
          Boolean(closingSnapClosing) &&
          Array.isArray(closingSnap.feeBreakdown) &&
          closingSnap.feeBreakdown.length > 0;
        const fee = hasClosingSnap
          ? {
              dividend: closingSnapClosing!.dividend_amount,
              managementFee: closingSnapClosing!.management_fee_amount,
              retained: closingSnapClosing!.retained_amount,
              dividendBreakdown: (closingSnap.dividendBreakdown ?? []).map((d) => ({
                name: d.name,
                amount: d.amount,
                pct: d.pct,
                profile_id: null,
                employee_id: null,
              })),
              feeBreakdown: (closingSnap.feeBreakdown ?? []).map((m) => ({
                name: m.name,
                amount: m.amount,
                pct: m.pct,
                profile_id: null,
                employee_id: null,
              })),
            }
          : computeFeeSplit(bs.operatingProfit, s);
        const pd = pctDrafts[s.id] ?? {
          dividend_pct: s.dividend_pct,
          management_fee_pct: s.management_fee_pct,
          retained_pct: s.retained_pct,
        };
        const sumPct =
          (Number(pd.dividend_pct) || 0) +
          (Number(pd.management_fee_pct) || 0) +
          (Number(pd.retained_pct) || 0);

        return (
          <Card key={s.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white sm:text-base">
                  {s.brands?.name} — Rasio {s.dividend_pct}% / {s.management_fee_pct}% / {s.retained_pct}%
                </h3>
                <p className="text-xs text-blue-200/80">
                  Laba Bersih (NP) {s.brands?.name}: <b className="text-white">{formatIDR(bs.operatingProfit)}</b>
                  {bs.feePaid > 0 ? ` · Fee Dibayar: ${formatIDR(bs.feePaid)} · Saldo Kas: ${formatIDR(bs.net)}` : ""}
                </p>
              </div>
              <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-blue-500/20 px-3 py-1 text-[11px] font-semibold leading-none text-blue-200 ring-1 ring-blue-400/30">
                Dividen / Mgmt Fee / Ditahan
              </span>
            </div>

            {bs.operatingProfit <= 0 && (
              <p className="mt-3 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3.5 py-2 text-xs text-amber-200">
                Belum ada transaksi / laba bersih masih ≤ Rp0 — seluruh pembagian untuk brand ini Rp0.
              </p>
            )}

            {/* Form Persentase Terkontrol dengan Validasi Live 100% */}
            {canEditFeeSplit(role) ? (
              <form
                onSubmit={(e) => savePct(e, s)}
                className="mt-3.5 flex flex-wrap items-end gap-3 rounded-2xl border border-white/10 bg-black/20 p-3"
              >
                <label className="text-xs text-blue-200/80">
                  Dividen (%)
                  <input
                    type="number"
                    step="0.01"
                    value={pd.dividend_pct}
                    onChange={(e) =>
                      setPctDrafts((prev) => ({
                        ...prev,
                        [s.id]: { ...pd, dividend_pct: Number(e.target.value) },
                      }))
                    }
                    className="mt-1 block w-24 rounded-xl border px-3 py-1.5 text-xs font-bold"
                  />
                </label>
                <label className="text-xs text-blue-200/80">
                  Management Fee (%)
                  <input
                    type="number"
                    step="0.01"
                    value={pd.management_fee_pct}
                    onChange={(e) =>
                      setPctDrafts((prev) => ({
                        ...prev,
                        [s.id]: { ...pd, management_fee_pct: Number(e.target.value) },
                      }))
                    }
                    className="mt-1 block w-24 rounded-xl border px-3 py-1.5 text-xs font-bold"
                  />
                </label>
                <label className="text-xs text-blue-200/80">
                  Ditahan Perusahaan (%)
                  <input
                    type="number"
                    step="0.01"
                    value={pd.retained_pct}
                    onChange={(e) =>
                      setPctDrafts((prev) => ({
                        ...prev,
                        [s.id]: { ...pd, retained_pct: Number(e.target.value) },
                      }))
                    }
                    className="mt-1 block w-24 rounded-xl border px-3 py-1.5 text-xs font-bold"
                  />
                </label>
                <div className="flex items-center gap-3">
                  <span
                    className={`rounded-xl px-3 py-1.5 text-xs font-bold ${
                      Math.round(sumPct * 100) === 10000
                        ? "bg-emerald-500/20 text-emerald-200"
                        : "bg-rose-500/20 text-rose-200"
                    }`}
                  >
                    Total: {Math.round(sumPct * 100) / 100}%
                  </span>
                  <button
                    type="submit"
                    disabled={Math.round(sumPct * 100) !== 10000}
                    className="rounded-xl bg-blue-600 px-4 py-1.5 text-xs font-bold text-white shadow shadow-blue-600/30 transition hover:bg-blue-500 disabled:opacity-40"
                  >
                    Simpan Rasio
                  </button>
                </div>
              </form>
            ) : (
              <div className="mt-3">
                <ReadOnlyNotice role={role} />
              </div>
            )}

            {/* 3 Kolom Distribusi: Dividen, Management Fee, Ditahan */}
            <div className="mt-3.5 grid grid-cols-1 gap-3 lg:grid-cols-3">
              {/* Dividen */}
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-blue-200/75">
                  Pool Dividen ({s.dividend_pct}%)
                </p>
                <p className="mt-1 text-lg font-black text-white">{formatIDR(fee.dividend)}</p>
                <ul className="mt-2.5 space-y-1.5">
                  {fee.dividendBreakdown.map((r, idx) => (
                    <li
                      key={`${s.id}-div-${idx}-${r.name}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/5 bg-black/20 px-3 py-2 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-white">{recipientLabel(r.name, r.profile_id)}</p>
                        <p className="text-slate-400">
                          {r.pct}% · <b className="text-emerald-300">{formatIDR(r.amount)}</b>
                        </p>
                      </div>
                    </li>
                  ))}
                  {fee.dividendBreakdown.length === 0 && (
                    <li className="text-xs text-slate-400">Belum ada penerima dividen.</li>
                  )}
                </ul>
              </div>

              {/* Management Fee */}
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-blue-200/75">
                  Pool Management Fee ({s.management_fee_pct}%)
                </p>
                <p className="mt-1 text-lg font-black text-white">{formatIDR(fee.managementFee)}</p>
                <ul className="mt-2.5 space-y-1.5">
                  {fee.feeBreakdown.map((r, idx) => (
                    <li
                      key={`${s.id}-fee-${idx}-${r.name}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/5 bg-black/20 px-3 py-2 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-white">{recipientLabel(r.name, r.profile_id)}</p>
                        <p className="text-slate-400">
                          {r.pct}% pool · <b className="text-blue-300">{formatIDR(r.amount)}</b>
                        </p>
                      </div>
                      {r.employee_id && (
                        <Link
                          href="/payslips"
                          title="Buka halaman Slip Gaji OPEX"
                          className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-slate-300 hover:bg-white/10"
                        >
                          Gaji OPEX ↗
                        </Link>
                      )}
                    </li>
                  ))}
                  {fee.feeBreakdown.length === 0 && (
                    <li className="text-xs text-slate-400">Belum ada penerima Management Fee.</li>
                  )}
                </ul>
              </div>

              {/* Ditahan Perusahaan */}
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-blue-200/75">
                  Laba Ditahan Perusahaan ({s.retained_pct}%)
                </p>
                <p className="mt-1 text-lg font-black text-white">{formatIDR(fee.retained)}</p>
                <p className="mt-2 text-xs leading-relaxed text-slate-400">
                  Cadangan kas &amp; modal putar kembali untuk ekspansi brand {s.brands?.name} (tidak dibagikan ke
                  individu).
                </p>
              </div>
            </div>

            {/* Editor Penerima Fee (Khusus Admin) */}
            {canEditFeeSplit(role) && drafts[s.id] && (
              <details className="mt-4 rounded-2xl border border-white/10 bg-black/20 p-4">
                <summary className="cursor-pointer text-sm font-bold text-blue-200 hover:text-white">
                  ⚙ Edit Daftar &amp; Porsi Penerima Fee / Dividen ({s.brands?.name})
                </summary>
                <p className="mt-2 text-xs text-slate-400">
                  Total porsi tiap daftar harus tepat 100%. Hubungkan tiap posisi ke akun profil terdaftar agar nama
                  pejabat otomatis muncul di slip.
                </p>
                {(["dividend", "fee"] as const).map((kind) => {
                  const list = drafts[s.id][kind];
                  const total = draftTotal(list);
                  const totalRounded = Math.round(total * 100) / 100;
                  const isExact100 = Math.round(total * 100) === 10000;
                  return (
                    <div key={kind} className="mt-4 border-t border-white/10 pt-3">
                      <p className="text-xs font-bold uppercase tracking-wider text-white">
                        {kind === "dividend" ? "Penerima Dividen" : "Penerima Management Fee"} — Total{" "}
                        <span className={isExact100 ? "text-emerald-300" : "text-rose-300"}>
                          {totalRounded}%
                        </span>{" "}
                        {list.length > 0 && !isExact100 && (
                          <span className="text-rose-300">(Wajib 100%)</span>
                        )}
                      </p>
                      <div className="mt-2 space-y-2">
                        {list.map((r, idx) => (
                          <div key={idx} className="flex flex-wrap items-center gap-2">
                            <input
                              value={r.name}
                              onChange={(e) =>
                                updateDraft(s.id, kind, idx, { name: e.target.value })
                              }
                              placeholder="Jabatan / Nama penerima"
                              className="min-w-0 flex-1 rounded-xl border px-3 py-1.5 text-xs"
                            />
                            <label className="flex items-center gap-1 text-xs">
                              <input
                                type="number"
                                min="0"
                                max="100"
                                step="0.01"
                                value={r.pct}
                                onChange={(e) =>
                                  updateDraft(s.id, kind, idx, { pct: Number(e.target.value) })
                                }
                                className="w-20 rounded-xl border px-2.5 py-1.5 text-xs font-bold"
                              />
                              %
                            </label>
                            <select
                              value={r.profile_id ?? ""}
                              onChange={(e) =>
                                pickProfileForDraft(s.id, kind, idx, e.target.value)
                              }
                              className="rounded-xl border px-2.5 py-1.5 text-xs"
                            >
                              <option value="">Hubungkan ke Profil — (opsional)</option>
                              {profiles.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.full_name ?? p.email} — {ROLE_LABELS[p.role]}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              onClick={() => removeDraftRow(s.id, kind, idx)}
                              className="rounded-xl border border-rose-400/25 bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-500/30"
                            >
                              Hapus
                            </button>
                          </div>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => addDraftRow(s.id, kind)}
                        className="mt-2 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-white/10"
                      >
                        + Tambah Baris Penerima
                      </button>
                    </div>
                  );
                })}
                <button
                  type="button"
                  onClick={() => saveRecipients(s)}
                  className="mt-4 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow shadow-blue-600/30 hover:bg-blue-500"
                >
                  Simpan Daftar Penerima
                </button>
              </details>
            )}
          </Card>
        );
      })}

      {/* Dividen Tahunan */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-white">Pencairan Dividen Tahunan</h3>
            <p className="text-xs text-slate-400">
              Dividen dicatat sebagai hak pemegang saham (accrual) per tutup buku dan dicairkan 1x per tahun.
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-blue-200">
            Tahun Buku
            <select
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              className="rounded-xl border px-3 py-1.5 text-xs font-bold text-white"
            >
              {[2025, 2026, 2027].map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </label>
        </div>

        {visibleSplits.map((s) => {
          const bs = annualSum(s.brand_id);
          const fee = annualFee(s);
          const paid = payoutsFor(s.brand_id);
          const brandAccruals = accruals.filter((a) => a.brand_id === s.brand_id && a.fiscal_year === year);
          const accByRecipient = accumulateDividendAccruals(brandAccruals, {
            brandId: s.brand_id,
            fiscalYear: year,
          });
          const totalTercatat = accByRecipient.reduce((sum, a) => sum + a.tercatatAmount, 0);
          const totalCair = accByRecipient.reduce((sum, a) => sum + a.cairAmount, 0);

          return (
            <div key={s.id} className="mt-4 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-bold text-white">
                  {s.brands?.name} — Tahun {year}
                </p>
                <p className="text-xs text-slate-300">
                  Laba Tahunan: <b className="text-white">{formatIDR(bs.net)}</b> · Estimasi Dividen ({s.dividend_pct}%):{" "}
                  <b className="text-emerald-300">{formatIDR(fee.dividend)}</b>
                </p>
              </div>

              <div className="mt-3 rounded-xl border border-white/10 bg-black/25 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-blue-200">
                    Akumulasi Accrual Dividen {year}
                  </p>
                  <p className="text-[11px] text-slate-300">
                    Tercatat (belum cair): <b className="text-amber-300">{formatIDR(totalTercatat)}</b>
                    {totalCair > 0 && (
                      <>
                        {" "}· Sudah cair: <b className="text-emerald-300">{formatIDR(totalCair)}</b>
                      </>
                    )}
                  </p>
                </div>

                {accByRecipient.length === 0 ? (
                  <p className="mt-2 text-[11px] text-slate-400">
                    Belum ada accrual dividen tercatat dari tutup buku di tahun {year}.
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1.5">
                    {accByRecipient.map((acc) => (
                      <li
                        key={acc.key}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/5 bg-white/[0.02] px-3 py-2"
                      >
                        <span className="font-semibold text-white">
                          {acc.recipientName}{" "}
                          <span className="text-[10px] font-normal text-slate-400">
                            ({acc.accrualCount} periode tutup buku)
                          </span>
                        </span>
                        <span className="text-[11px]">
                          {acc.tercatatAmount > 0 && (
                            <span className="font-bold text-amber-300">
                              Tercatat: {formatIDR(acc.tercatatAmount)}
                            </span>
                          )}
                          {acc.tercatatAmount > 0 && acc.cairAmount > 0 && " · "}
                          {acc.cairAmount > 0 && (
                            <span className="font-bold text-emerald-300">
                              Cair: {formatIDR(acc.cairAmount)}
                            </span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {editable && totalTercatat > 0 && (
                  <button
                    type="button"
                    disabled={disbursingBrandId === s.brand_id}
                    onClick={() => disburseAnnual(s.brand_id, s.brands?.name ?? "Brand", totalTercatat)}
                    className="mt-3 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow shadow-emerald-600/30 hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {disbursingBrandId === s.brand_id
                      ? "Mencairkan…"
                      : `Cairkan Dividen Tahunan ${year} (${formatIDR(totalTercatat)})`}
                  </button>
                )}
              </div>

              {paid.length > 0 && (
                <div className="mt-3">
                  <p className="text-[11px] font-semibold text-slate-400">
                    Catatan Pencairan Historis ({year})
                  </p>
                  <ul className="mt-1.5 space-y-2 text-xs">
                    {paid.map((p) => (
                      <li
                        key={p.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/25 px-3.5 py-2.5"
                      >
                        <span className="text-slate-200">
                          <b className="text-white">{p.recipient_name}</b> · {formatIDR(p.amount)} ·{" "}
                          <span
                            className={
                              p.status === "sudah_dibayar" ? "text-emerald-300" : "text-amber-300"
                            }
                          >
                            {p.status === "sudah_dibayar" ? "Sudah dibayar" : "Belum dibayar"}
                          </span>
                          {p.sent_at ? ` · Terkirim (${p.sent_via})` : ""}
                        </span>
                        <span className="flex items-center gap-2">
                          <button
                            onClick={() => setSelectedPayout(p)}
                            className="rounded-lg border border-blue-400/30 bg-blue-500/20 px-2.5 py-1 font-semibold text-blue-200 hover:bg-blue-500/30"
                          >
                            Buka Slip
                          </button>
                          {editable && (
                            <button
                              onClick={() => togglePayout(p)}
                              className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 font-semibold text-slate-200 hover:bg-white/15"
                            >
                              {p.status === "sudah_dibayar" ? "Batalkan Lunas" : "✓ Tandai Dibayar"}
                            </button>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          );
        })}

        {divMsg && <p className="mt-3 text-xs text-blue-200">{divMsg}</p>}
      </Card>

      {/* MODAL SLIP DIVIDEN TAHUNAN */}
      {selectedPayout && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setSelectedPayout(null)}
        >
          <div className="max-w-xl flex-1" onClick={(e) => e.stopPropagation()}>
            <Card className="payslip-print">
              {(() => {
                const divBrand = brands.find((b) => b.id === selectedPayout.brand_id) ?? null;
                const logoSrc = getBrandLogo(divBrand);
                return (
                  <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
                    <div className="flex items-center gap-3">
                      {logoSrc ? (
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/20 bg-white p-1.5 shadow-sm">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={logoSrc} alt={divBrand?.name ?? "Logo Brand"} className="max-h-full max-w-full object-contain" />
                        </div>
                      ) : (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-blue-400/30 bg-blue-500/20 text-xs font-black text-white">
                          {(divBrand?.name ?? "VF").slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-widest text-blue-300">
                          {divBrand?.name ? `${divBrand.name} · ` : ""}PT Vektora Teknologi Nusantara
                        </p>
                        <h3 className="text-base font-black text-white sm:text-lg">SLIP PENCAIRAN DIVIDEN</h3>
                        <p className="text-[11px] text-slate-300">
                          Tahun Buku {selectedPayout.year} · {payoutLabel} · {selectedPayout.brands?.name ?? ""}
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => setSelectedPayout(null)}
                      className="rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-white print:hidden"
                    >
                      ✕ Tutup
                    </button>
                  </div>
                );
              })()}
              <div className="mt-4 space-y-2 text-xs">
                <p className="flex justify-between">
                  <span className="text-slate-300">Penerima</span>
                  <b className="text-white">{payoutLabel}</b>
                </p>
                <p className="flex justify-between">
                  <span className="text-slate-300">Brand</span>
                  <b className="text-white">{selectedPayout.brands?.name ?? "—"}</b>
                </p>
                <p className="flex justify-between">
                  <span className="text-slate-300">Porsi Dividen</span>
                  <b className="text-white">{selectedPayout.pct_of_dividend}%</b>
                </p>
                <p className="flex items-center justify-between rounded-xl border border-blue-400/30 bg-blue-500/15 p-3 text-xs">
                  <span className="font-bold text-blue-100">Total Dividen Diterima</span>
                  <b className="text-sm font-black text-white sm:text-base">{formatIDR(selectedPayout.amount)}</b>
                </p>
                <p className="text-xs text-slate-400">
                  Status:{" "}
                  {selectedPayout.status === "sudah_dibayar"
                    ? `Sudah dibayar${selectedPayout.paid_at ? " · " + formatDateID(selectedPayout.paid_at) : ""}`
                    : "Belum dibayar"}
                </p>
              </div>
              <div className="mt-6 flex justify-between text-xs text-slate-400">
                <span>
                  Disetujui,
                  <br />
                  <br />
                  <br />
                  _________________<br />
                  PT Vektora
                </span>
                <span className="text-right">
                  Diterima oleh,
                  <br />
                  <br />
                  <br />
                  _________________<br />
                  {payoutLabel}
                </span>
              </div>
              <div className="mt-5 flex flex-wrap gap-2 border-t border-white/10 pt-3 print:hidden">
                <button
                  onClick={() =>
                    printWithTitle(
                      `Slip Dividen ${selectedPayout.year} - ${payoutLabel || selectedPayout.recipient_name}${
                        selectedPayout.brands?.name ? ` - ${selectedPayout.brands.name}` : ""
                      }`
                    )
                  }
                  className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white"
                >
                  🖨 Cetak Slip
                </button>
                <a
                  href={waLinkDiv(selectedPayout)}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white"
                >
                  Kirim WhatsApp ↗
                </a>
                {editable && (
                  <>
                    <select
                      value={sendVia}
                      onChange={(e) => setSendVia(e.target.value as "whatsapp" | "email" | "langsung")}
                      className="rounded-xl border px-2.5 py-1 text-xs"
                    >
                      <option value="whatsapp">WhatsApp</option>
                      <option value="email">Email</option>
                      <option value="langsung">Langsung</option>
                    </select>
                    <button
                      onClick={() =>
                        updatePayout(selectedPayout, {
                          sent_at: new Date().toISOString(),
                          sent_via: sendVia,
                        })
                      }
                      className="rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-semibold text-white"
                    >
                      Catat Terkirim
                    </button>
                  </>
                )}
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* MODAL SLIP MANAGEMENT FEE / DIVIDEN PER ORANG */}
      {personSlip && personSlipData && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setPersonSlip(null)}
        >
          <div className="max-h-[90vh] max-w-xl flex-1 overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <Card className="payslip-print">
              {(() => {
                const logoSrc = getBrandLogo(personSlipData.scopeBrand);
                const slipTitle =
                  personSlipData.feeRoles.length > 0 && personSlipData.divRoles.length > 0
                    ? "SLIP MANAGEMENT FEE & DIVIDEN"
                    : personSlipData.divRoles.length > 0
                    ? "SLIP DIVIDEN"
                    : "SLIP MANAGEMENT FEE";
                return (
                  <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3">
                    <div className="flex items-center gap-3">
                      {logoSrc ? (
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/20 bg-white p-1.5 shadow-sm">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={logoSrc}
                            alt={personSlipData.scopeBrand?.name ?? "Logo Brand"}
                            className="max-h-full max-w-full object-contain"
                          />
                        </div>
                      ) : (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-blue-400/30 bg-blue-500/20 text-xs font-black text-white">
                          {(personSlipData.scopeBrand?.name ?? "VF").slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-widest text-blue-300">
                          {personSlipData.scopeBrand ? `${personSlipData.scopeBrand.name} · ` : ""}PT Vektora Teknologi
                          Nusantara
                        </p>
                        <h3 className="text-base font-black text-white sm:text-lg">{slipTitle}</h3>
                        <p className="text-[11px] text-slate-300">
                          {personSlipData.person.displayName} ·{" "}
                          {personSlipData.scopeBrand ? personSlipData.scopeBrand.name : "Semua Brand"}
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={() => setPersonSlip(null)}
                      className="rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-white print:hidden"
                    >
                      ✕ Tutup
                    </button>
                  </div>
                );
              })()}

              {/* Kontrol Periode & Opsi Dividen (tidak ikut tercetak) */}
              <div className="mt-3 flex flex-wrap items-center gap-2.5 text-xs print:hidden">
                <div className="inline-flex rounded-xl border border-white/10 bg-black/30 p-0.5">
                  <button
                    type="button"
                    onClick={() => setSlipPeriodMode("all")}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      slipPeriodMode === "all" ? "bg-blue-600 text-white" : "text-slate-300 hover:text-white"
                    }`}
                  >
                    Kumulatif
                  </button>
                  <button
                    type="button"
                    onClick={() => setSlipPeriodMode("month")}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      slipPeriodMode === "month" ? "bg-blue-600 text-white" : "text-slate-300 hover:text-white"
                    }`}
                  >
                    Per Bulan
                  </button>
                </div>
                {slipPeriodMode === "month" && (
                  <input
                    type="month"
                    value={feeSlipMonth}
                    onChange={(e) => setFeeSlipMonth(e.target.value)}
                    className="rounded-xl border px-2.5 py-1 text-xs font-bold text-white"
                  />
                )}
                {personSlipData.hasFeeRoles && personSlipData.hasDividendRoles && (
                  <label className="ml-auto inline-flex cursor-pointer items-center gap-1.5 text-blue-200">
                    <input
                      type="checkbox"
                      checked={personSlip.includeDividend}
                      onChange={(e) =>
                        setPersonSlip((cur) =>
                          cur ? { ...cur, includeDividend: e.target.checked } : cur
                        )
                      }
                      className="h-3.5 w-3.5 rounded accent-emerald-500"
                    />
                    Sertakan Dividen
                  </label>
                )}
              </div>

              <div className="mt-4 space-y-2.5 text-xs sm:text-sm">
                <p className="flex justify-between">
                  <span className="text-slate-300">Penerima</span>
                  <b className="text-white">{personSlipData.person.displayName}</b>
                </p>
                <p className="flex justify-between">
                  <span className="text-slate-300">Brand</span>
                  <b className="text-white">
                    {personSlipData.scopeBrand ? personSlipData.scopeBrand.name : "Semua Brand"}
                  </b>
                </p>
                <p className="flex justify-between">
                  <span className="text-slate-300">Periode</span>
                  <b className="text-white">{personSlipData.periodLabel}</b>
                </p>

                {personSlipData.feeRoles.length > 0 && (
                  <div className="rounded-xl border border-white/10 bg-black/25 p-3">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-blue-200">
                      Rincian Management Fee ({personSlipData.feeRoles.length} peran)
                    </p>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {personSlipData.feeRoles.map((r, idx) => (
                        <li key={`slip-fee-${idx}-${r.roleName}`} className="flex items-center justify-between gap-2">
                          <span className="text-slate-200">
                            {r.roleName}
                            {!personSlipData.scopeBrand ? ` (${r.brandName})` : ""}{" "}
                            <span className="text-slate-400">· {r.pct}% pool</span>
                          </span>
                          <b className="shrink-0 text-white">{formatIDR(r.amount)}</b>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {personSlipData.divRoles.length > 0 && (
                  <div className="rounded-xl border border-white/10 bg-black/25 p-3">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-200">
                      Rincian Dividen ({personSlipData.divRoles.length} bagian)
                    </p>
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {personSlipData.divRoles.map((r, idx) => (
                        <li key={`slip-div-${idx}-${r.roleName}`} className="flex items-center justify-between gap-2">
                          <span className="text-slate-200">
                            {r.roleName}
                            {!personSlipData.scopeBrand ? ` (${r.brandName})` : ""}{" "}
                            <span className="text-slate-400">· {r.pct}%</span>
                          </span>
                          <b className="shrink-0 text-white">{formatIDR(r.amount)}</b>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <p className="flex items-center justify-between rounded-xl border border-blue-400/30 bg-blue-500/15 p-3 text-sm sm:text-base">
                  <span className="font-bold text-blue-100">Total Diterima</span>
                  <b className="font-black text-white">{formatIDR(personSlipData.totalAmount)}</b>
                </p>
              </div>

              <div className="mt-6 flex justify-between text-xs text-slate-400">
                <span>
                  Disetujui,
                  <br />
                  <br />
                  <br />
                  _________________<br />
                  PT Vektora
                </span>
                <span className="text-right">
                  Diterima oleh,
                  <br />
                  <br />
                  <br />
                  _________________<br />
                  {personSlipData.person.displayName}
                </span>
              </div>
              <div className="mt-5 flex flex-wrap gap-2 border-t border-white/10 pt-3 print:hidden">
                <button
                  onClick={() => {
                    const kindLabel =
                      personSlipData.feeRoles.length > 0 && personSlipData.divRoles.length > 0
                        ? "Slip Management Fee & Dividen"
                        : personSlipData.divRoles.length > 0
                        ? "Slip Dividen"
                        : "Slip Management Fee";
                    const brandLabel = personSlipData.scopeBrand ? personSlipData.scopeBrand.name : "Semua Brand";
                    const periodTag = slipPeriodMode === "all" ? "Kumulatif" : feeSlipMonth;
                    printWithTitle(
                      `${kindLabel} - ${personSlipData.person.displayName} - ${brandLabel} - ${periodTag}`
                    );
                  }}
                  className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white"
                >
                  🖨 Cetak Slip
                </button>
                <a
                  href={waLinkPersonSlip()}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white"
                >
                  Kirim WhatsApp ↗
                </a>
                <button
                  onClick={() => navigator.clipboard?.writeText(waLinkPersonSlip())}
                  className="rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-white"
                >
                  Salin Tautan WA
                </button>
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* MODAL KONFIRMASI PAID MANAGEMENT FEE */}
      {payModalPerson && (() => {
        const feeStatus = getPersonFeeStatus(payModalPerson);
        const toPay = feeStatus.brandBreakdown.filter((b) => b.remaining > 0);
        const isSubmitting = payingKey === payModalPerson.key;
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
            onClick={() => !isSubmitting && setPayModalPerson(null)}
          >
            <div
              className="finora-surface w-full max-w-md overflow-hidden rounded-3xl p-5 text-slate-100 shadow-2xl sm:p-6"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-3.5">
                <div className="flex items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-emerald-400/35 bg-emerald-500/20 text-emerald-300">
                    <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  </div>
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-widest text-emerald-300">
                      Konfirmasi Pembayaran
                    </p>
                    <h3 className="text-base font-bold text-white">Bayar Management Fee</h3>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setPayModalPerson(null)}
                  className="rounded-full bg-white/10 px-2.5 py-1 text-xs font-semibold text-slate-200 transition hover:bg-white/20 disabled:opacity-40"
                >
                  ✕
                </button>
              </div>

              {/* Ringkasan Penerima & Nominal */}
              <div className="mt-4 rounded-2xl border border-emerald-400/25 bg-emerald-500/10 p-4">
                <p className="text-[11px] font-medium text-emerald-200/80">Penerima</p>
                <p className="mt-0.5 text-sm font-bold text-white">{payModalPerson.displayName}</p>
                <div className="mt-3 flex items-baseline justify-between border-t border-emerald-400/20 pt-3">
                  <span className="text-xs font-semibold text-emerald-100">Nominal Dibayar</span>
                  <span className="text-xl font-black tracking-tight text-emerald-300">
                    {formatIDR(feeStatus.remaining)}
                  </span>
                </div>
              </div>

              {/* Rincian Per Brand & Peran */}
              <div className="mt-3.5 rounded-2xl border border-white/10 bg-black/25 p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-blue-200/80">
                  Rincian Pencatatan Transaksi
                </p>
                <ul className="mt-2 space-y-1.5 text-xs">
                  {toPay.map((b) => (
                    <li key={b.brandId} className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-white">{b.brandName}</p>
                        <p className="text-[11px] text-slate-400">{b.roles.join(" · ")}</p>
                      </div>
                      <b className="shrink-0 text-slate-100">{formatIDR(b.remaining)}</b>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Tanggal & Metode Pembayaran */}
              <div className="mt-3.5 grid grid-cols-2 gap-2.5">
                <label className="block text-[11px] text-blue-200/80">
                  Tanggal Bayar
                  <input
                    type="date"
                    value={payDate}
                    onChange={(e) => setPayDate(e.target.value)}
                    className="mt-1 w-full rounded-xl border px-2.5 py-2 text-xs text-white"
                  />
                </label>
                <label className="block text-[11px] text-blue-200/80">
                  Metode Pembayaran
                  <select
                    value={payMethod}
                    onChange={(e) => setPayMethod(e.target.value)}
                    className="mt-1 w-full rounded-xl border px-2.5 py-2 text-xs text-white"
                  >
                    <option value="Transfer">Transfer</option>
                    <option value="BCA VA">BCA VA</option>
                    <option value="QRIS">QRIS</option>
                    <option value="Tunai">Tunai</option>
                    <option value="DANA">DANA</option>
                    <option value="GoPay / OVO">GoPay / OVO</option>
                    <option value="ShopeePay">ShopeePay</option>
                  </select>
                </label>
              </div>

              <p className="mt-3 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[11px] leading-relaxed text-slate-300">
                Transaksi pengeluaran kategori <b className="text-white">Management Fee</b> akan otomatis tercatat
                dan langsung mengurangi <b className="text-white">Saldo Kas</b> (tanpa mengubah porsi penerima lain).
              </p>

              <div className="mt-4 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => setPayModalPerson(null)}
                  className="rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:bg-white/15 disabled:opacity-40"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={confirmPayPersonFee}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-lg shadow-emerald-600/30 transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  {isSubmitting ? "Menyimpan…" : "✓ Konfirmasi Paid"}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}


export type PaymentStatus = "sudah_dibayar" | "belum_reimburse";
export type TransactionKind = "income" | "expense";

export interface Brand {
  id: string;
  name: string;
  slug: string;
  segment: string | null;
  description: string | null;
  logo_url?: string | null;
  is_active: boolean;
}

export interface Channel {
  id: string;
  brand_id: string | null;
  name: string;
  slug: string;
  is_active: boolean;
}

export interface TransactionRow {
  id: string;
  brand_id: string;
  channel_id: string | null;
  kind: TransactionKind;
  txn_date: string;
  description: string;
  category: string | null;
  amount: number;
  payment_method: string | null;
  ref: string | null;
  notes: string | null;
  payment_status: PaymentStatus;
  reimbursed_at: string | null;
  created_at?: string;
  // Bayar hutang (24 Nov 2026): pembayaran cicilan/pelunasan yang tercatat
  // sebagai transaksi expense terhubung ke liabilities.id.
  liability_id?: string | null;
  brands?: { name: string } | null;
  channels?: { name: string } | null;
  liabilities?: { creditor: string } | null;
}

export interface AssetRow {
  id: string;
  brand_id: string;
  name: string;
  category: string | null;
  qty: number;
  unit_price: number;
  total_price: number;
  purchased_at: string | null;
  condition: string | null;
  notes: string | null;
  brands?: { name: string } | null;
}

export interface LiabilityRow {
  id: string;
  brand_id: string | null;
  creditor: string;
  amount: number;
  remaining_amount: number;
  due_date: string | null;
  monthly_installment: number | null;
  months: number | null;
  paid_by: "company" | "investor";
  status: string;
  notes: string | null;
  // Aset terkait (24 Nov 2026): hutang yang dibayar "menjadi aset" —
  // saat lunas, aset sepenuhnya milik perusahaan.
  asset_id?: string | null;
  brands?: { name: string } | null;
  assets?: { name: string } | null;
}

export interface EmployeeRow {
  id: string;
  brand_id: string;
  name: string;
  role: string | null;
  team: string | null;
  monthly_salary: number;
  is_fixed_cost: boolean;
  is_management: boolean;
  is_active: boolean;
  brands?: { name: string } | null;
}

export interface FeeSplitRow {
  id: string;
  brand_id: string;
  dividend_pct: number;
  management_fee_pct: number;
  retained_pct: number;
  // Penerima fee (24 Nov 2026): tiap penerima boleh terhubung ke seorang
  // employee (employee_id opsional, null bila bukan tim — mis. komisaris
  // eksternal). Tautan ini disimpan di dalam objek jsonb, struktur tabel
  // fee_splits TIDAK berubah.
  // Peran ganda (24 Nov 2026, Mattin): Febri = investor (dividen 70%)
  // SEKALIGUS komisaris (fee 7%) — satu orang dapat dividen + fee. Karena
  // itu penerima dihubungkan ke PROFIL terdaftar (profile_id), bukan hanya
  // ke employee: investor/komisaris adalah profil, bukan karyawan. Bila
  // profil yang dipilih punya employee_id, employee_id ikut terisi supaya
  // tautan "Lihat slip gaji" tetap jalan. employee_id lama dipertahankan
  // untuk kompatibilitas — jangan dihapus.
  dividend_recipients: { name: string; pct_of_dividend: number; employee_id?: string | null; profile_id?: string | null }[];
  management_fee_recipients: { name: string; pct_of_fee: number; employee_id?: string | null; profile_id?: string | null }[];
  effective_from: string | null;
  brands?: { name: string } | null;
}

/** Aturan inti: Belum reimburse dicatat tapi TIDAK masuk total. */
export function countedAmount(t: { kind: TransactionKind; amount: number; payment_status: PaymentStatus }): number {
  if (t.kind === "expense" && t.payment_status === "belum_reimburse") return 0;
  return t.amount;
}

export function isProfitDistribution(t: {
  kind: TransactionKind;
  category?: string | null;
  description?: string | null;
  ref?: string | null;
}): boolean {
  if (t.kind !== "expense") return false;
  const cat = (t.category ?? "").trim().toLowerCase();
  if (cat === "management fee" || cat === "dividen") return true;
  const ref = (t.ref ?? "").trim().toUpperCase();
  if (ref.startsWith("MFEE|") || ref.startsWith("DIV|")) return true;
  // Fallback untuk transfer manual yang terlanjur memakai kategori Operasional/Lainnya
  if (!cat || cat === "operasional" || cat === "lainnya") {
    const desc = (t.description ?? "").toLowerCase();
    if (/\b(management\s*fee|mgmt\s*fee|dividen)\b/.test(desc)) return true;
  }
  return false;
}

/**
 * Aturan ringkasan kas & laba (NP):
 * - `expense` hanya menghitung pengeluaran operasional (OPEX) yang sudah dibayar
 *   (`!t.liability_id && !isProfitDistribution(t)`).
 * - `debtPaid` menghitung pembayaran/cicilan hutang yang sudah dibayar.
 * - `feePaid` menghitung pembayaran distribusi laba (Management Fee / Dividen).
 * - `operatingProfit` (NP dasar pembagian fee) = `income - expense - debtPaid`,
 *   agar membayar fee satu penerima tidak mengecilkan porsi penerima lainnya.
 * - `net` (Saldo Kas Bersih) = `income - expense - debtPaid - feePaid`,
 *   sehingga bayar hutang maupun bayar fee langsung mengurangi saldo kas.
 * - `belumReimburse` dicatat tapi tidak mengurangi saldo sampai direimburse.
 */
export function summarize(transactions: TransactionRow[]) {
  const income = transactions
    .filter((t) => t.kind === "income")
    .reduce((s, t) => s + t.amount, 0);
  const expenseCounted = transactions
    .filter((t) => t.kind === "expense" && !t.liability_id && !isProfitDistribution(t))
    .reduce((s, t) => s + countedAmount(t), 0);
  const debtPaid = transactions
    .filter((t) => t.kind === "expense" && Boolean(t.liability_id))
    .reduce((s, t) => s + countedAmount(t), 0);
  const feePaid = transactions
    .filter((t) => t.kind === "expense" && !t.liability_id && isProfitDistribution(t))
    .reduce((s, t) => s + countedAmount(t), 0);
  const belumReimburse = transactions
    .filter((t) => t.kind === "expense" && t.payment_status === "belum_reimburse")
    .reduce((s, t) => s + t.amount, 0);
  const operatingProfit = income - expenseCounted - debtPaid;
  const net = operatingProfit - feePaid;
  return { income, expense: expenseCounted, debtPaid, feePaid, belumReimburse, operatingProfit, net };
}

/**
 * Pembagian fee: hanya bila laba bersih > 0, kalau negatif distribusi = 0.
 * Mengembalikan rupiah per komponen + per penerima.
 */
export function computeFeeSplit(
  netProfit: number,
  split: FeeSplitRow
): {
  dividend: number;
  managementFee: number;
  retained: number;
  dividendBreakdown: { name: string; amount: number; pct: number; employee_id?: string | null; profile_id?: string | null }[];
  feeBreakdown: { name: string; amount: number; pct: number; employee_id?: string | null; profile_id?: string | null }[];
} {
  if (netProfit <= 0) {
    return {
      dividend: 0,
      managementFee: 0,
      retained: 0,
      dividendBreakdown: (split.dividend_recipients ?? []).map((r) => ({ name: r.name, amount: 0, pct: r.pct_of_dividend, employee_id: r.employee_id ?? null, profile_id: r.profile_id ?? null })),
      feeBreakdown: (split.management_fee_recipients ?? []).map((r) => ({ name: r.name, amount: 0, pct: r.pct_of_fee, employee_id: r.employee_id ?? null, profile_id: r.profile_id ?? null })),
    };
  }
  const dividend = Math.round((netProfit * split.dividend_pct) / 100);
  const managementFee = Math.round((netProfit * split.management_fee_pct) / 100);
  const retained = netProfit - dividend - managementFee;
  return {
    dividend,
    managementFee,
    retained,
    dividendBreakdown: (split.dividend_recipients ?? []).map((r) => ({
      name: r.name,
      amount: Math.round((dividend * r.pct_of_dividend) / 100),
      pct: r.pct_of_dividend,
      employee_id: r.employee_id ?? null,
      profile_id: r.profile_id ?? null,
    })),
    feeBreakdown: (split.management_fee_recipients ?? []).map((r) => ({
      name: r.name,
      amount: Math.round((managementFee * r.pct_of_fee) / 100),
      pct: r.pct_of_fee,
      employee_id: r.employee_id ?? null,
      profile_id: r.profile_id ?? null,
    })),
  };
}

/**
 * Ambil 1 konfigurasi fee_splits terbaru per brand_id agar tidak terjadi
 * duplikasi atau double-count antar brand bila tabel punya baris historis.
 */
export function latestFeeSplitsByBrand(splits: FeeSplitRow[]): FeeSplitRow[] {
  const byBrand = new Map<string, FeeSplitRow>();
  for (const s of splits) {
    const prev = byBrand.get(s.brand_id);
    if (!prev) {
      byBrand.set(s.brand_id, s);
      continue;
    }
    const prevDate = prev.effective_from ?? "";
    const curDate = s.effective_from ?? "";
    if (curDate > prevDate) {
      byBrand.set(s.brand_id, s);
    }
  }
  return Array.from(byBrand.values());
}

export interface PersonPayoutRole {
  brandId: string;
  brandName: string;
  kind: "management_fee" | "dividend";
  roleName: string;
  pct: number;
  amount: number;
}

export interface PersonPayoutSummary {
  key: string;
  profileId: string | null;
  displayName: string;
  managementFeeTotal: number;
  dividendTotal: number;
  totalAmount: number;
  roles: PersonPayoutRole[];
}

/**
 * Gabungkan total Management Fee & Dividen per orang (berdasarkan profile_id,
 * atau nama bila belum terhubung ke profil) untuk profil yang memegang
 * beberapa peran sekaligus dalam satu atau lintas brand.
 */
export function aggregateFeeSplitByPerson(
  items: { brandName: string; netProfit: number; split: FeeSplitRow }[],
  profiles: Profile[] = [],
  options: { includeDividendInTotal?: boolean } = {}
): PersonPayoutSummary[] {
  const includeDividendInTotal = options.includeDividendInTotal ?? false;
  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const byPerson = new Map<string, PersonPayoutSummary>();

  function upsert(
    profileId: string | null | undefined,
    roleName: string,
    brandId: string,
    brandName: string,
    kind: "management_fee" | "dividend",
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

    if (kind === "management_fee") {
      entry.managementFeeTotal += amount;
      entry.totalAmount += amount;
    } else {
      entry.dividendTotal += amount;
      if (includeDividendInTotal) {
        entry.totalAmount += amount;
      }
    }
    entry.roles.push({ brandId, brandName, kind, roleName: cleanName, pct, amount });
  }

  for (const { brandName, netProfit, split } of items) {
    const fee = computeFeeSplit(netProfit, split);
    for (const r of fee.feeBreakdown) {
      upsert(r.profile_id, r.name, split.brand_id, brandName, "management_fee", r.pct, r.amount);
    }
    for (const r of fee.dividendBreakdown) {
      upsert(r.profile_id, r.name, split.brand_id, brandName, "dividend", r.pct, r.amount);
    }
  }

  return Array.from(byPerson.values()).sort((a, b) => b.totalAmount - a.totalAmount);
}

export function fixedCostOpex(employees: EmployeeRow[]): number {
  return employees
    .filter((e) => e.is_active && e.is_fixed_cost && !e.is_management)
    .reduce((s, e) => s + e.monthly_salary, 0);
}

// ---------- Login, peran & tim ----------
export type AppRole = "admin" | "management" | "komisaris" | "investor" | "karyawan";

export interface Profile {
  id: string;
  email: string;
  full_name: string | null;
  role: AppRole;
  brand_ids: string[] | null;
  employee_id: string | null;
  is_accountant?: boolean | null;
  active: boolean;
  created_at?: string;
}

// ---------- Slip gaji ----------
export type PayrollStatus = "draft" | "final" | "paid";
export type PayslipStatus = "belum_dibayar" | "sudah_dibayar";
export type SendVia = "whatsapp" | "email" | "langsung" | null;

export interface PayrollPeriod {
  id: string;
  brand_id: string;
  period: string; // YYYY-MM
  status: PayrollStatus;
  notes: string | null;
  created_at?: string;
  brands?: { name: string } | null;
}

export interface PayslipLine {
  label: string;
  amount: number;
}

export interface Payslip {
  id: string;
  payroll_period_id: string;
  employee_id: string | null;
  // Snapshot nama saat slip dibuat (24 Nov 2026): slip tetap menampilkan
  // nama walau karyawan sudah dihapus (employee_id jadi null).
  employee_name?: string | null;
  base_salary: number;
  allowances: PayslipLine[];
  deductions: PayslipLine[];
  gross: number;
  total_deductions: number;
  net_pay: number;
  status: PayslipStatus;
  paid_at: string | null;
  sent_at: string | null;
  sent_via: SendVia;
  notes: string | null;
  employees?: { name: string; role: string | null; team: string | null; brand_id: string; is_management?: boolean } | null;
  payroll_periods?: { period: string; brand_id: string } | null;
}

export function payslipTotals(slips: Payslip[]) {
  const totalNet = slips.reduce((s, p) => s + p.net_pay, 0);
  const paid = slips.filter((p) => p.status === "sudah_dibayar").reduce((s, p) => s + p.net_pay, 0);
  const outstanding = totalNet - paid;
  return { totalNet, paid, outstanding, count: slips.length };
}

/**
 * Slip yang sudah dibayar masuk OPEX bulan itu; yang belum = tunggakan.
 * KOREKSI 24 Nov 2026: sebelumnya SEMUA slip yang dibayar dihitung OPEX,
 * termasuk slip management — padahal gaji management dibayar dari
 * Management Fee, bukan OPEX (sama seperti fixedCostOpex). Sekarang
 * opexFromPayslips hanya menghitung slip karyawan (is_management false);
 * slip management dihitung terpisah oleh managementFeeFromPayslips.
 */
export function opexFromPayslips(slips: Payslip[]): number {
  return slips
    .filter((p) => p.status === "sudah_dibayar" && !p.employees?.is_management)
    .reduce((s, p) => s + p.net_pay, 0);
}

/** Slip management yang sudah dibayar — keluar dari Management Fee, bukan OPEX. */
export function managementFeeFromPayslips(slips: Payslip[]): number {
  return slips
    .filter((p) => p.status === "sudah_dibayar" && p.employees?.is_management)
    .reduce((s, p) => s + p.net_pay, 0);
}

// ---------- Dividen tahunan (cair 1x per tahun) ----------
export type DividendPayoutStatus = "belum_dibayar" | "sudah_dibayar";

export interface DividendPayout {
  id: string;
  brand_id: string;
  year: number;
  recipient_name: string;
  pct_of_dividend: number;
  amount: number;
  status: DividendPayoutStatus;
  paid_at: string | null;
  // Terkirim (24 Nov 2026): seperti slip gaji — "Tandai terkirim" hanya
  // mencatat sent_at + sent_via, pengiriman tetap manual lewat WhatsApp.
  sent_at: string | null;
  sent_via: SendVia;
  notes: string | null;
  created_at?: string;
  brands?: { name: string } | null;
}

// ---------- Audit log — riwayat ubah/hapus transaksi (24 Nov 2026) ----------
// Setiap edit/delete transaksi menulis satu baris di sini (actor = profil
// yang login). Dibaca di halaman /history (admin + management saja).
export type AuditAction = "edit" | "delete";

export interface AuditLogRow {
  id: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  action: AuditAction;
  table_name: string;
  record_id: string | null;
  record_label: string | null;
  old_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  created_at: string;
}

// ---------- Modal & pajak ----------
export interface CapitalContribution {
  id: string;
  brand_id: string;
  contributor: string;
  role: string | null; // pemodal / eksekutor
  amount: number | null; // null = Belum dicatat (jangan ditebak)
  contributed_at: string | null;
  status: "belum_dicatat" | "aktif";
  notes: string | null;
  brands?: { name: string } | null;
}

export interface TaxRow {
  id: string;
  brand_id: string;
  type: string; // PPN / PPh
  period: string | null;
  amount: number;
  status: string;
  notes: string | null;
  brands?: { name: string } | null;
}

// ---------- Tutup Buku Bulanan (book_closings) ----------
export interface BookClosingFeeSnapshot {
  dividend_pct: number;
  management_fee_pct: number;
  retained_pct: number;
  dividendBreakdown: { name: string; amount: number; pct: number }[];
  feeBreakdown: { name: string; amount: number; pct: number }[];
}

export interface BookClosingRow {
  id: string;
  brand_id: string;
  period: string; // Label periode, mis. "Nov–Des 2026" atau "2026-11"
  start_date?: string | null; // YYYY-MM-DD (rentang mulai tutup buku)
  cutoff_date: string; // YYYY-MM-DD (rentang akhir / cut-off tutup buku)
  income: number;
  expense: number;
  debt_paid: number;
  fee_paid: number;
  belum_reimburse: number;
  operating_profit: number;
  net_cash: number;
  dividend_amount: number;
  management_fee_amount: number;
  retained_amount: number;
  payroll_total: number;
  fee_split_snapshot: BookClosingFeeSnapshot | Record<string, unknown>;
  notes: string | null;
  closed_at: string;
  closed_by: string | null;
  closed_by_name: string | null;
  brands?: { name: string } | null;
}

/** Cek apakah tanggal transaksi (YYYY-MM-DD) masuk ke rentang yang sudah tutup buku. */
export function findClosedPeriodForDate(
  closings: BookClosingRow[],
  brandId: string,
  txnDate: string
): BookClosingRow | undefined {
  if (!brandId || !txnDate || txnDate.length < 10) return undefined;
  return closings.find((c) => {
    if (c.brand_id !== brandId) return false;
    const start =
      c.start_date ||
      (/^\d{4}-\d{2}$/.test(c.period) ? `${c.period}-01` : c.cutoff_date);
    return txnDate >= start && txnDate <= c.cutoff_date;
  });
}

// ---------- Accrual Dividen per Tutup Buku (cair 1x per tahun) ----------
export type DividendAccrualStatus = "tercatat" | "cair";

export interface DividendAccrual {
  id: string;
  brand_id: string;
  book_closing_id: string | null;
  fiscal_year: number;
  period: string;
  start_date: string | null;
  cutoff_date: string;
  recipient_name: string;
  profile_id: string | null;
  employee_id: string | null;
  pct_of_dividend: number;
  amount: number;
  status: DividendAccrualStatus;
  paid_at: string | null;
  payout_transaction_id: string | null;
  notes: string | null;
  created_at: string;
  brands?: { name: string } | null;
}

export interface DividendAccumulationItem {
  key: string;
  recipientName: string;
  profileId: string | null;
  employeeId: string | null;
  fiscalYear: number;
  brandId: string;
  tercatatAmount: number;
  cairAmount: number;
  totalAmount: number;
  accrualCount: number;
  tercatatCount: number;
  cairCount: number;
}

export function accumulateDividendAccruals(
  accruals: DividendAccrual[],
  filter?: { brandId?: string; fiscalYear?: number }
): DividendAccumulationItem[] {
  const map = new Map<string, DividendAccumulationItem>();
  for (const a of accruals) {
    if (filter?.brandId && filter.brandId !== "all" && a.brand_id !== filter.brandId) continue;
    if (filter?.fiscalYear && a.fiscal_year !== filter.fiscalYear) continue;
    const cleanName = a.recipient_name.trim() || "Tanpa Nama";
    const personKey = a.profile_id ? `profile:${a.profile_id}` : `name:${cleanName.toLowerCase()}`;
    const key = `${a.brand_id}:${a.fiscal_year}:${personKey}`;
    let entry = map.get(key);
    if (!entry) {
      entry = {
        key,
        recipientName: cleanName,
        profileId: a.profile_id ?? null,
        employeeId: a.employee_id ?? null,
        fiscalYear: a.fiscal_year,
        brandId: a.brand_id,
        tercatatAmount: 0,
        cairAmount: 0,
        totalAmount: 0,
        accrualCount: 0,
        tercatatCount: 0,
        cairCount: 0,
      };
      map.set(key, entry);
    }
    const amt = Number(a.amount) || 0;
    entry.totalAmount += amt;
    entry.accrualCount += 1;
    if (a.status === "cair") {
      entry.cairAmount += amt;
      entry.cairCount += 1;
    } else {
      entry.tercatatAmount += amt;
      entry.tercatatCount += 1;
    }
  }
  return Array.from(map.values()).sort((a, b) => b.totalAmount - a.totalAmount);
}



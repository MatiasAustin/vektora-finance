export type WhereIsItSource = "all" | "store" | "strava";
export type WhereIsItStatus = "paid" | "pending" | "all";

export interface WhereIsItIncomeQuery {
  startDate?: string;
  from?: string;
  endDate?: string;
  to?: string;
  source?: WhereIsItSource;
  status?: WhereIsItStatus;
  limit?: number;
  offset?: number;
  syncMayar?: boolean;
}

export interface WhereIsItSummary {
  transactionCount: number;
  totalUnits: number;
  grossIncome: number;
  totalGatewayFee: number;
  netIncome: number;
  pendingReceivable: number;
  totalSubtotal: number;
  totalShippingFee: number;
  averageOrderValue: number;
}

export interface WhereIsItBreakdownBucket {
  transactionCount?: number;
  count?: number;
  totalUnits?: number;
  units?: number;
  grossIncome?: number;
  gross?: number;
  totalGatewayFee?: number;
  gatewayFee?: number;
  netIncome?: number;
  net?: number;
  pendingReceivable?: number;
  amount?: number;
  [key: string]: unknown;
}

export type WhereIsItBreakdownMap =
  | Record<string, WhereIsItBreakdownBucket | number>
  | Array<WhereIsItBreakdownBucket & { key?: string; label?: string; name?: string; source?: string; month?: string; day?: string; date?: string; paymentMethod?: string; method?: string }>;

export interface WhereIsItBreakdown {
  bySource: WhereIsItBreakdownMap;
  byMonth: WhereIsItBreakdownMap;
  byDay: WhereIsItBreakdownMap;
  byPaymentMethod: WhereIsItBreakdownMap;
}

export interface WhereIsItPagination {
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export interface WhereIsItTransaction {
  id: string;
  orderNumber: string;
  source: string;
  date: string;
  paidAt: string | null;
  customerName: string | null;
  customerEmail: string | null;
  description: string;
  qty: number;
  subtotal: number;
  shippingFee: number;
  orderTotal: number;
  paidAmount: number;
  pendingAmount: number;
  gatewayFee: number;
  netAmount: number;
  currency: string;
  paymentStatus: string;
  paymentMethod: string | null;
  paymentGateway: string | null;
  channel: string | null;
  orderStatus: string | null;
}

export interface WhereIsItIncomeResponse {
  summary: WhereIsItSummary;
  breakdown: WhereIsItBreakdown;
  pagination: WhereIsItPagination;
  transactions: WhereIsItTransaction[];
}

export interface NormalizedBreakdownRow {
  label: string;
  count: number;
  units: number;
  gross: number;
  fee: number;
  net: number;
}

/** Format Date ke YYYY-MM-DD pada zona waktu Asia/Jakarta. */
export function toJakartaDateString(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

/** Ekstrak tanggal YYYY-MM-DD Asia/Jakarta dari ISO timestamp atau date string. */
export function extractJakartaDate(isoOrDate: string | null | undefined): string {
  if (!isoOrDate) return toJakartaDateString();
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate)) return isoOrDate;
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return isoOrDate.slice(0, 10);
  return toJakartaDateString(d);
}

/** Normalisasi breakdown (object map atau array) menjadi daftar baris seragam untuk UI. */
export function normalizeBreakdown(input: WhereIsItBreakdownMap | null | undefined): NormalizedBreakdownRow[] {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.map((item, idx) => {
      const label =
        String(
          item.label ??
            item.name ??
            item.source ??
            item.month ??
            item.day ??
            item.date ??
            item.paymentMethod ??
            item.method ??
            item.key ??
            `Item ${idx + 1}`
        );
      return {
        label,
        count: Number(item.transactionCount ?? item.count ?? 0),
        units: Number(item.totalUnits ?? item.units ?? 0),
        gross: Number(item.grossIncome ?? item.gross ?? item.amount ?? 0),
        fee: Number(item.totalGatewayFee ?? item.gatewayFee ?? 0),
        net: Number(item.netIncome ?? item.net ?? item.grossIncome ?? item.amount ?? 0),
      };
    });
  }

  return Object.entries(input).map(([label, val]) => {
    if (typeof val === "number") {
      return { label, count: 0, units: 0, gross: val, fee: 0, net: val };
    }
    return {
      label,
      count: Number(val?.transactionCount ?? val?.count ?? 0),
      units: Number(val?.totalUnits ?? val?.units ?? 0),
      gross: Number(val?.grossIncome ?? val?.gross ?? val?.amount ?? 0),
      fee: Number(val?.totalGatewayFee ?? val?.gatewayFee ?? 0),
      net: Number(val?.netIncome ?? val?.net ?? val?.grossIncome ?? val?.amount ?? 0),
    };
  });
}

/** Tag unik untuk mencegah duplikasi saat impor transaksi WhereIsIt ke Supabase. */
export function whereIsItSyncTag(whereIsItId: string): string {
  return `whereisit_id:${whereIsItId}`;
}

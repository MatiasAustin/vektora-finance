import { formatDateID } from "@/lib/format";
import type { BookClosingRow } from "@/lib/types";
import { toJakartaDateString } from "@/lib/whereisit";

export type PeriodMode = "all" | "day" | "week" | "month" | "closing" | "year";

export interface PeriodFilterState {
  mode: PeriodMode;
  day: string; // YYYY-MM-DD
  weekDate: string; // YYYY-MM-DD (patokan minggu Senin-Minggu)
  month: string; // YYYY-MM
  year: string; // YYYY
  closingId: string; // BookClosingRow.id
}

export function createDefaultPeriodFilter(mode: PeriodMode = "all"): PeriodFilterState {
  const today = toJakartaDateString();
  return {
    mode,
    day: today,
    weekDate: today,
    month: today.slice(0, 7),
    year: today.slice(0, 4),
    closingId: "",
  };
}

export function lastDayOfMonthStr(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (!y || !m) return toJakartaDateString();
  const d = new Date(y, m, 0);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** Hitung rentang Senin–Minggu dari tanggal YYYY-MM-DD. */
export function getWeekRange(anchorDate: string): { start: string; end: string } {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(anchorDate)
    ? new Date(`${anchorDate}T00:00:00`)
    : new Date();
  const dayOfWeek = base.getDay(); // 0=Min, 1=Sen, ... 6=Sab
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const mon = new Date(base);
  mon.setDate(base.getDate() + diffToMonday);
  const sun = new Date(mon);
  sun.setDate(mon.getDate() + 6);

  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  return { start: fmt(mon), end: fmt(sun) };
}

export function resolveSelectedClosing(
  filter: PeriodFilterState,
  closings: BookClosingRow[],
  brandId?: string
): BookClosingRow | undefined {
  const scoped =
    brandId && brandId !== "all"
      ? closings.filter((c) => c.brand_id === brandId)
      : closings;
  if (filter.closingId) {
    const exact = scoped.find((c) => c.id === filter.closingId);
    if (exact) return exact;
  }
  return scoped[0];
}

export function getPeriodRange(
  filter: PeriodFilterState,
  closings: BookClosingRow[] = [],
  brandId?: string
): { start?: string; end?: string; label: string; closing?: BookClosingRow } {
  switch (filter.mode) {
    case "day":
      return {
        start: filter.day,
        end: filter.day,
        label: `Harian · ${formatDateID(filter.day)}`,
      };
    case "week": {
      const { start, end } = getWeekRange(filter.weekDate);
      return {
        start,
        end,
        label: `Mingguan · ${formatDateID(start)} – ${formatDateID(end)}`,
      };
    }
    case "month":
      return {
        start: `${filter.month}-01`,
        end: lastDayOfMonthStr(filter.month),
        label: `Bulanan · ${filter.month}`,
      };
    case "year":
      return {
        start: `${filter.year}-01-01`,
        end: `${filter.year}-12-31`,
        label: `Tahunan · ${filter.year}`,
      };
    case "closing": {
      const closing = resolveSelectedClosing(filter, closings, brandId);
      if (!closing) {
        return {
          start: "9999-12-31",
          end: "0000-01-01",
          label: "Tutup Buku · Belum ada data",
        };
      }
      const start =
        closing.start_date ||
        (/^\d{4}-\d{2}$/.test(closing.period) ? `${closing.period}-01` : closing.cutoff_date);
      return {
        start,
        end: closing.cutoff_date,
        label: `Tutup Buku · ${closing.brands?.name ?? "Brand"} · ${closing.period} (${formatDateID(
          start
        )} – ${formatDateID(closing.cutoff_date)})`,
        closing,
      };
    }
    case "all":
    default:
      return { label: "Semua Waktu" };
  }
}

export function filterTransactionsByPeriod<T extends { txn_date: string; brand_id?: string }>(
  txns: T[],
  filter: PeriodFilterState,
  closings: BookClosingRow[] = [],
  brandId?: string
): T[] {
  if (filter.mode === "all") return txns;
  const range = getPeriodRange(filter, closings, brandId);
  return txns.filter((t) => {
    if (range.closing && t.brand_id && t.brand_id !== range.closing.brand_id) {
      return false;
    }
    if (range.start && t.txn_date < range.start) return false;
    if (range.end && t.txn_date > range.end) return false;
    return true;
  });
}

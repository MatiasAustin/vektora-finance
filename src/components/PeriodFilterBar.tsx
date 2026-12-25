"use client";

import Link from "next/link";
import { formatDateID } from "@/lib/format";
import {
  getPeriodRange,
  getWeekRange,
  type PeriodFilterState,
  type PeriodMode,
} from "@/lib/period";
import type { BookClosingRow } from "@/lib/types";

const MODE_OPTIONS: { value: PeriodMode; label: string }[] = [
  { value: "all", label: "Semua" },
  { value: "day", label: "Hari" },
  { value: "week", label: "Minggu" },
  { value: "month", label: "Bulan" },
  { value: "closing", label: "Tutup Buku" },
  { value: "year", label: "Tahun" },
];

export function PeriodFilterBar({
  value,
  onChange,
  closings = [],
  brandId,
}: {
  value: PeriodFilterState;
  onChange: (next: PeriodFilterState) => void;
  closings?: BookClosingRow[];
  brandId?: string;
}) {
  const scopedClosings =
    brandId && brandId !== "all"
      ? closings.filter((c) => c.brand_id === brandId)
      : closings;
  const range = getPeriodRange(value, closings, brandId);
  const weekRange = value.mode === "week" ? getWeekRange(value.weekDate) : null;

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[10px] font-bold uppercase tracking-wider text-blue-200/75">
            Periode
          </span>
          {MODE_OPTIONS.map((opt) => {
            const active = value.mode === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  if (opt.value === "closing" && !value.closingId && scopedClosings[0]) {
                    onChange({ ...value, mode: opt.value, closingId: scopedClosings[0].id });
                  } else {
                    onChange({ ...value, mode: opt.value });
                  }
                }}
                className={`rounded-xl px-2.5 py-1 text-[11px] font-semibold transition ${
                  active
                    ? "bg-blue-600 text-white shadow shadow-blue-600/30"
                    : "border border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <span className="inline-flex items-center rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[10px] font-medium text-blue-200">
          {range.label}
        </span>
      </div>

      {value.mode !== "all" && (
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/10 text-xs">
          {value.mode === "day" && (
            <label className="inline-flex items-center gap-2 text-blue-200/80">
              <span>Tanggal:</span>
              <input
                type="date"
                value={value.day}
                onChange={(e) => onChange({ ...value, day: e.target.value })}
                className="rounded-xl border border-white/15 bg-white/5 px-2.5 py-1 text-xs text-white"
              />
            </label>
          )}

          {value.mode === "week" && (
            <>
              <label className="inline-flex items-center gap-2 text-blue-200/80">
                <span>Pilih tanggal di minggu:</span>
                <input
                  type="date"
                  value={value.weekDate}
                  onChange={(e) => onChange({ ...value, weekDate: e.target.value })}
                  className="rounded-xl border border-white/15 bg-white/5 px-2.5 py-1 text-xs text-white"
                />
              </label>
              {weekRange && (
                <span className="text-[11px] text-slate-400">
                  ({formatDateID(weekRange.start)} – {formatDateID(weekRange.end)})
                </span>
              )}
            </>
          )}

          {value.mode === "month" && (
            <label className="inline-flex items-center gap-2 text-blue-200/80">
              <span>Bulan:</span>
              <input
                type="month"
                value={value.month}
                onChange={(e) => onChange({ ...value, month: e.target.value })}
                className="rounded-xl border border-white/15 bg-white/5 px-2.5 py-1 text-xs text-white"
              />
            </label>
          )}

          {value.mode === "year" && (
            <label className="inline-flex items-center gap-2 text-blue-200/80">
              <span>Tahun:</span>
              <input
                type="number"
                min={2020}
                max={2099}
                value={value.year}
                onChange={(e) => onChange({ ...value, year: e.target.value })}
                className="w-24 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1 text-xs text-white"
              />
            </label>
          )}

          {value.mode === "closing" && (
            <div className="flex flex-wrap items-center gap-2">
              {scopedClosings.length > 0 ? (
                <label className="inline-flex items-center gap-2 text-blue-200/80">
                  <span>Arsip Tutup Buku:</span>
                  <select
                    value={range.closing?.id ?? value.closingId}
                    onChange={(e) => onChange({ ...value, closingId: e.target.value })}
                    className="rounded-xl border border-white/15 bg-slate-900 px-2.5 py-1 text-xs text-white"
                  >
                    {scopedClosings.map((c) => {
                      const start =
                        c.start_date ||
                        (/^\d{4}-\d{2}$/.test(c.period) ? `${c.period}-01` : c.cutoff_date);
                      return (
                        <option key={c.id} value={c.id}>
                          {c.brands?.name ?? "Brand"} · {c.period} ({formatDateID(start)} –{" "}
                          {formatDateID(c.cutoff_date)})
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : (
                <span className="text-[11px] text-amber-300">
                  Belum ada periode tutup buku.{" "}
                  <Link href="/closings" className="underline hover:text-amber-200">
                    Buat tutup buku di sini →
                  </Link>
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

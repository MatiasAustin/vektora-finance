"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { isSupabaseConfigured } from "@/lib/supabase";
import { AccessDenied, Card, EmptySupabase } from "@/components/ui";
import { canEdit, useAuth } from "@/lib/auth";
import { useBrandsChannels } from "@/lib/useData";
import {
  WhereIsItConfigModal,
  type SafeWhereIsItConfigClient,
} from "@/components/WhereIsItConfigModal";

export default function SettingsPage() {
  const { role, profile, loading: authLoading } = useAuth();
  const editable = canEdit(role, profile);
  const { brands } = useBrandsChannels();
  const [selectedBrandId, setSelectedBrandId] = useState("");
  const [configOpen, setConfigOpen] = useState(false);
  const [extCfg, setExtCfg] = useState<SafeWhereIsItConfigClient | null>(null);

  useEffect(() => {
    if (brands.length && !selectedBrandId) {
      setSelectedBrandId(brands[0].id);
    }
  }, [brands, selectedBrandId]);

  const activeBrand = useMemo(
    () => brands.find((b) => b.id === selectedBrandId) ?? null,
    [brands, selectedBrandId]
  );

  const loadExternalStatus = useCallback(async (brandId: string) => {
    if (!brandId) return;
    try {
      const res = await fetch(
        `/api/integrations/external-income?brandId=${encodeURIComponent(brandId)}`,
        { cache: "no-store" }
      );
      if (res.ok) {
        setExtCfg((await res.json()) as SafeWhereIsItConfigClient);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!authLoading && (role === "admin" || role === "management") && selectedBrandId) {
      loadExternalStatus(selectedBrandId);
    }
  }, [authLoading, role, selectedBrandId, loadExternalStatus]);

  if (!isSupabaseConfigured) return <EmptySupabase />;
  if (authLoading) return <p className="text-blue-200/70">Memuat pengaturan…</p>;
  if (role !== "admin" && role !== "management") return <AccessDenied />;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-base font-bold text-white sm:text-lg">Pengaturan Sistem &amp; Akuntansi</h2>
        <p className="text-xs text-blue-200/75">
          Konfigurasi aturan kategori transaksi, metode pembayaran, integrasi API per brand, dan struktur modul PT
          Vektora Teknologi Nusantara.
        </p>
      </div>

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-white">Integrasi API Income Eksternal (Multi-Brand)</h3>
              {extCfg && (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                    extCfg.configured
                      ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/30"
                      : "bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/30"
                  }`}
                >
                  {extCfg.configured
                    ? `Terhubung${extCfg.maskedApiKey ? ` · ${extCfg.maskedApiKey}` : ""}`
                    : "Belum dikonfigurasi"}
                </span>
              )}
            </div>
            <p className="text-xs leading-relaxed text-slate-300">
              Atur URL endpoint dan <code className="rounded bg-white/10 px-1">X-API-Key</code> untuk masing-masing
              brand di Vektora Finance (tersimpan aman di database server).
            </p>
            {extCfg?.apiUrl && (
              <p className="text-[11px] text-slate-400">
                Endpoint aktif: <code className="text-blue-200">{extCfg.apiUrl}</code>
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {brands.length > 0 && (
              <select
                value={selectedBrandId}
                onChange={(e) => setSelectedBrandId(e.target.value)}
                className="rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-xs text-white"
              >
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
            {editable && selectedBrandId && (
              <button
                type="button"
                onClick={() => setConfigOpen(true)}
                className="rounded-xl bg-gradient-to-r from-blue-500 to-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg shadow-blue-600/25 hover:from-blue-400 hover:to-blue-500"
              >
                Konfigurasi API
              </button>
            )}
            <Link
              href="/external-income"
              className="rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-blue-200 hover:bg-white/10"
            >
              Buka Income Eksternal ↗
            </Link>
          </div>
        </div>
      </Card>

      <Card>
        <h3 className="text-sm font-bold text-white">Kategori &amp; Metode Pembayaran Transaksi</h3>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
          Untuk menghindari input yang berulang/tumpang-tindih, form transaksi kini langsung menggunakan{" "}
          <b className="text-white">Kategori</b> (mis. Penjualan, Operasional, Bahan Baku, Logistik) dan{" "}
          <b className="text-white">Metode Pembayaran</b> (mis. Transfer, QRIS, Shopee, Tokopedia, Tunai) tanpa perlu
          memilih dropdown Channel terpisah.
        </p>
      </Card>

      <Card>
        <h3 className="text-sm font-bold text-white">Pintasan Konfigurasi Modul</h3>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Link
            href="/brands"
            className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 transition hover:bg-white/[0.08]"
          >
            <p className="font-bold text-white">Kelola Brand &amp; Unit</p>
            <p className="mt-1 text-xs text-slate-400">Tambah atau nonaktifkan brand (WhereIsIt, Moonimo, dst).</p>
          </Link>
          <Link
            href="/fee-split"
            className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 transition hover:bg-white/[0.08]"
          >
            <p className="font-bold text-white">Rasio Pembagian Fee</p>
            <p className="mt-1 text-xs text-slate-400">Atur persentase Dividen, Management Fee, dan Laba Ditahan.</p>
          </Link>
          <Link
            href="/team"
            className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 transition hover:bg-white/[0.08]"
          >
            <p className="font-bold text-white">Tim &amp; Hak Akses</p>
            <p className="mt-1 text-xs text-slate-400">Kelola akun login, peran, dan hak akses per brand.</p>
          </Link>
        </div>
      </Card>

      <WhereIsItConfigModal
        open={configOpen}
        onClose={() => setConfigOpen(false)}
        brandId={selectedBrandId}
        brandName={activeBrand?.name}
        onSaved={(cfg) => setExtCfg(cfg)}
      />
    </div>
  );
}

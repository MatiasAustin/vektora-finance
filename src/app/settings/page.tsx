"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { isSupabaseConfigured } from "@/lib/supabase";
import { formatDateID } from "@/lib/format";
import { AccessDenied, Card, EmptySupabase } from "@/components/ui";
import { canEdit, useAuth } from "@/lib/auth";
import { useBrandsChannels } from "@/lib/useData";
import {
  WhereIsItConfigModal,
  type SafeWhereIsItConfigClient,
} from "@/components/WhereIsItConfigModal";

interface SafeMcpTokenClient {
  id: string;
  name: string;
  maskedApiKey: string;
  createdAt: string;
}

interface SafeMcpConfigClient {
  configured: boolean;
  enabled: boolean;
  tokens: SafeMcpTokenClient[];
  maskedApiKey: string | null;
  source: "database" | "env" | "none";
  updatedAt: string | null;
  dbError?: string | null;
  plainToken?: string | null;
}

export default function SettingsPage() {
  const { role, profile, loading: authLoading } = useAuth();
  const editable = canEdit(role, profile);
  const { brands } = useBrandsChannels();
  const [selectedBrandId, setSelectedBrandId] = useState("");
  const [configOpen, setConfigOpen] = useState(false);
  const [extCfg, setExtCfg] = useState<SafeWhereIsItConfigClient | null>(null);

  const [mcpCfg, setMcpCfg] = useState<SafeMcpConfigClient | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpMsg, setMcpMsg] = useState("");
  const [newToken, setNewToken] = useState<string | null>(null);
  const [tokenName, setTokenName] = useState("");

  const [emailProvider, setEmailProvider] = useState<"resend" | "smtp">("resend");
  const [emailFrom, setEmailFrom] = useState("");
  const [resendKey, setResendKey] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPass, setSmtpPass] = useState("");
  const [emailMasked, setEmailMasked] = useState<string | null>(null);
  const [emailConfigured, setEmailConfigured] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailMsg, setEmailMsg] = useState("");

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

  const loadMcpStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/integrations/mcp", { cache: "no-store" });
      const json = await res.json();
      if (res.ok) {
        const cfg = json as SafeMcpConfigClient;
        setMcpCfg(cfg);
        if (cfg.dbError) {
          setMcpMsg(`DB Error: ${cfg.dbError}`);
        }
      } else {
        setMcpMsg(json?.error || `Gagal memuat status MCP (HTTP ${res.status})`);
      }
    } catch {
      setMcpMsg("Gagal memuat status MCP dari server.");
    }
  }, []);

  const loadEmailStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/integrations/email", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        configured?: boolean;
        provider?: "resend" | "smtp" | null;
        fromEmail?: string;
        maskedSecret?: string | null;
        smtpHost?: string;
        smtpPort?: number;
        smtpUser?: string;
      };
      setEmailConfigured(Boolean(json.configured));
      if (json.provider) setEmailProvider(json.provider);
      if (json.fromEmail) setEmailFrom(json.fromEmail);
      if (json.smtpHost) setSmtpHost(json.smtpHost);
      if (json.smtpPort) setSmtpPort(String(json.smtpPort));
      if (json.smtpUser) setSmtpUser(json.smtpUser);
      setEmailMasked(json.maskedSecret ?? null);
    } catch {
      // ignore
    }
  }, []);

  async function saveEmailConfig(e: React.FormEvent) {
    e.preventDefault();
    setEmailBusy(true);
    setEmailMsg("");
    try {
      const res = await fetch("/api/integrations/email", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: emailProvider,
          fromEmail: emailFrom,
          resendApiKey: resendKey || undefined,
          smtpHost,
          smtpPort: Number(smtpPort || 587),
          smtpUser,
          smtpPass: smtpPass || undefined,
          smtpSecure: Number(smtpPort || 587) === 465,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        configured?: boolean;
        maskedSecret?: string | null;
      };
      if (!res.ok) {
        setEmailMsg(json.error || `Gagal simpan (HTTP ${res.status})`);
        return;
      }
      setEmailConfigured(Boolean(json.configured));
      setEmailMasked(json.maskedSecret ?? null);
      setResendKey("");
      setSmtpPass("");
      setEmailMsg("Konfigurasi pengirim email tersimpan.");
    } finally {
      setEmailBusy(false);
    }
  }

  useEffect(() => {
    if (!authLoading && (role === "admin" || role === "management") && selectedBrandId) {
      loadExternalStatus(selectedBrandId);
    }
    if (!authLoading && role === "admin") {
      loadMcpStatus();
      loadEmailStatus();
    }
  }, [authLoading, role, selectedBrandId, loadExternalStatus, loadMcpStatus, loadEmailStatus]);

  async function createMcpToken(e: React.FormEvent) {
    e.preventDefault();
    setMcpBusy(true);
    setMcpMsg("");
    try {
      const res = await fetch("/api/integrations/mcp", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          name: tokenName.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setMcpMsg(json?.error || "Gagal membuat token MCP.");
      } else {
        setMcpCfg(json as SafeMcpConfigClient);
        setNewToken(json.plainToken || null);
        setTokenName("");
        setMcpMsg("Token MCP baru ditambahkan ke daftar aktif. Salin token di bawah sekarang.");
      }
    } catch {
      setMcpMsg("Gagal menghubungi server.");
    } finally {
      setMcpBusy(false);
    }
  }

  async function revokeMcpToken(tok: SafeMcpTokenClient) {
    if (!confirm(`Cabut token MCP "${tok.name}" (${tok.maskedApiKey})? Client yang memakai token ini tidak akan bisa mengakses MCP lagi.`)) {
      return;
    }
    setMcpBusy(true);
    setMcpMsg("");
    try {
      const res = await fetch("/api/integrations/mcp", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke", tokenId: tok.id }),
      });
      const json = await res.json();
      if (res.ok) {
        setMcpCfg(json as SafeMcpConfigClient);
        setMcpMsg(`Token "${tok.name}" berhasil dicabut.`);
      } else {
        setMcpMsg(json?.error || "Gagal mencabut token MCP.");
      }
    } catch {
      setMcpMsg("Gagal menghubungi server.");
    } finally {
      setMcpBusy(false);
    }
  }

  async function toggleMcpEnabled() {
    if (!mcpCfg) return;
    setMcpBusy(true);
    setMcpMsg("");
    try {
      const res = await fetch("/api/integrations/mcp", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "toggle", enabled: !mcpCfg.enabled }),
      });
      const json = await res.json();
      if (res.ok) setMcpCfg(json as SafeMcpConfigClient);
      else setMcpMsg(json?.error || "Gagal mengubah status MCP.");
    } catch {
      setMcpMsg("Gagal menghubungi server.");
    } finally {
      setMcpBusy(false);
    }
  }

  const mcpEndpointUrl =
    typeof window !== "undefined" ? `${window.location.origin}/api/mcp` : "/api/mcp";

  if (!isSupabaseConfigured) return <EmptySupabase />;
  if (authLoading) return <p className="text-blue-200/70">Memuat pengaturan…</p>;
  if (role !== "admin" && role !== "management") return <AccessDenied />;

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-base font-bold text-white sm:text-lg">Pengaturan Sistem &amp; Akuntansi</h2>
        <p className="text-xs text-blue-200/75">
          Konfigurasi aturan kategori transaksi, metode pembayaran, integrasi API per brand, dan MCP Server.
        </p>
      </div>

      {/* MCP Server Card (Admin Only) */}
      {role === "admin" && (
        <Card className="border-blue-400/25 bg-blue-950/30 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-white">MCP Server (Koneksi ke Muse / AI Client)</h3>
                {mcpCfg && (
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                      mcpCfg.configured && mcpCfg.enabled
                        ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/30"
                        : "bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/30"
                    }`}
                  >
                    {!mcpCfg.configured
                      ? "Belum ada token"
                      : mcpCfg.enabled
                      ? `Aktif · ${mcpCfg.tokens.length} token`
                      : "Nonaktif"}
                  </span>
                )}
              </div>
              <p className="text-xs leading-relaxed text-slate-300">
                Hubungkan Muse atau AI client lain ke Vektora Finance melalui protokol MCP (Streamable HTTP JSON-RPC).
                Setiap client bisa memakai token masing-masing tanpa menimpa token yang sudah aktif.
              </p>
              <p className="text-[11px] text-slate-400">
                Endpoint MCP: <code className="text-blue-200">{mcpEndpointUrl}</code>
              </p>
            </div>

            {mcpCfg?.configured && (
              <button
                type="button"
                onClick={toggleMcpEnabled}
                disabled={mcpBusy}
                className="rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-50"
              >
                {mcpCfg.enabled ? "Nonaktifkan MCP" : "Aktifkan MCP"}
              </button>
            )}
          </div>

          <form onSubmit={createMcpToken} className="flex flex-wrap items-center gap-2">
            <input
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
              placeholder="Nama token (mis. Muse, Antigravity, Cursor)"
              className="min-w-[220px] flex-1 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white placeholder:text-slate-400"
            />
            <button
              type="submit"
              disabled={mcpBusy}
              className="rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg shadow-emerald-600/25 hover:from-emerald-400 hover:to-emerald-500 disabled:opacity-50"
            >
              {mcpBusy ? "Memproses…" : "+ Buat Token Baru"}
            </button>
          </form>

          {mcpMsg && (
            <p className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs text-blue-100">
              {mcpMsg}
            </p>
          )}

          {newToken && (
            <div className="space-y-2 rounded-2xl border border-emerald-400/30 bg-emerald-950/40 p-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-emerald-200">Token MCP Baru (simpan sekarang):</span>
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(newToken)}
                  className="rounded-lg border border-emerald-400/30 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-semibold text-emerald-100 hover:bg-emerald-500/30"
                >
                  Salin Token
                </button>
              </div>
              <code className="block break-all rounded-xl bg-black/40 p-2 text-[11px] text-emerald-200">
                {newToken}
              </code>
              <p className="text-[11px] text-slate-300">Konfigurasi JSON untuk Muse / MCP Client:</p>
              <pre className="overflow-x-auto rounded-xl bg-black/40 p-2 text-[10px] text-blue-100">
{JSON.stringify(
  {
    mcpServers: {
      "vektora-finance": {
        url: mcpEndpointUrl,
        headers: {
          Authorization: `Bearer ${newToken}`,
        },
      },
    },
  },
  null,
  2
)}
              </pre>
            </div>
          )}

          {/* Daftar Token MCP Aktif */}
          <div className="space-y-2">
            <p className="text-xs font-semibold text-blue-200/80">
              Daftar Token MCP Aktif ({mcpCfg?.tokens?.length ?? 0})
            </p>
            {(!mcpCfg || mcpCfg.tokens.length === 0) ? (
              <p className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-xs text-slate-400">
                Belum ada token MCP aktif. Klik &quot;+ Buat Token Baru&quot; di atas.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {mcpCfg.tokens.map((tok) => (
                  <li
                    key={tok.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-white">{tok.name}</span>
                        <code className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-emerald-200">
                          {tok.maskedApiKey}
                        </code>
                      </div>
                      <p className="mt-0.5 text-[10px] text-slate-400">
                        Dibuat: {formatDateID(tok.createdAt)}
                      </p>
                    </div>
                    {tok.id !== "env_var" && (
                      <button
                        type="button"
                        onClick={() => revokeMcpToken(tok)}
                        disabled={mcpBusy}
                        className="rounded-xl border border-rose-400/25 bg-rose-500/15 px-3 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/30 disabled:opacity-50"
                      >
                        Cabut
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}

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

      {role === "admin" && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white">Pengirim Email (Undangan &amp; Slip)</h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Digunakan untuk mengirim link undangan tim, slip management fee, dan slip gaji ke email asli member.
              </p>
            </div>
            <span
              className={`rounded-full px-3 py-1 text-[10px] font-semibold ring-1 ${
                emailConfigured
                  ? "bg-emerald-500/20 text-emerald-200 ring-emerald-400/30"
                  : "bg-amber-500/20 text-amber-200 ring-amber-400/30"
              }`}
            >
              {emailConfigured ? `Terhubung (${emailProvider.toUpperCase()})` : "Belum Dikonfigurasi"}
            </span>
          </div>

          <form onSubmit={saveEmailConfig} className="mt-4 space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-blue-200">Provider Email</span>
                <select
                  value={emailProvider}
                  onChange={(e) => setEmailProvider(e.target.value as "resend" | "smtp")}
                  className="mt-1 w-full rounded-xl border px-3 py-2 text-xs text-white"
                >
                  <option value="resend">Resend API</option>
                  <option value="smtp">SMTP (Gmail / Zoho / Custom)</option>
                </select>
              </label>
              <label className="block">
                <span className="text-blue-200">From Email</span>
                <input
                  type="text"
                  value={emailFrom}
                  onChange={(e) => setEmailFrom(e.target.value)}
                  placeholder="Vektora Finance <finance@vektora.id>"
                  className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
                />
              </label>
            </div>

            {emailProvider === "resend" ? (
              <label className="block">
                <span className="text-blue-200">
                  Resend API Key {emailMasked ? `(tersimpan: ${emailMasked})` : ""}
                </span>
                <input
                  type="password"
                  value={resendKey}
                  onChange={(e) => setResendKey(e.target.value)}
                  placeholder="re_..."
                  className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
                />
              </label>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="text-blue-200">SMTP Host</span>
                  <input
                    type="text"
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="smtp.gmail.com"
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
                  />
                </label>
                <label className="block">
                  <span className="text-blue-200">SMTP Port</span>
                  <input
                    type="number"
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    placeholder="587"
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
                  />
                </label>
                <label className="block">
                  <span className="text-blue-200">SMTP Username</span>
                  <input
                    type="text"
                    value={smtpUser}
                    onChange={(e) => setSmtpUser(e.target.value)}
                    placeholder="finance@gmail.com"
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
                  />
                </label>
                <label className="block">
                  <span className="text-blue-200">
                    SMTP Password {emailMasked ? `(tersimpan: ${emailMasked})` : ""}
                  </span>
                  <input
                    type="password"
                    value={smtpPass}
                    onChange={(e) => setSmtpPass(e.target.value)}
                    placeholder="App Password"
                    className="mt-1 w-full rounded-xl border border-white/15 bg-black/30 px-3 py-2 text-xs text-white"
                  />
                </label>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={emailBusy}
                className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {emailBusy ? "Menyimpan…" : "Simpan Konfigurasi Email"}
              </button>
              {emailMsg && <span className="text-xs text-blue-200">{emailMsg}</span>}
            </div>
          </form>
        </Card>
      )}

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

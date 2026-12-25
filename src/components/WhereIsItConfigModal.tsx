"use client";

import { useEffect, useState } from "react";

export interface SafeWhereIsItConfigClient {
  brandId?: string;
  configured: boolean;
  apiUrl: string;
  hasApiKey: boolean;
  maskedApiKey: string | null;
  source: "database" | "env" | "none";
  updatedAt: string | null;
  dbError?: string | null;
}

const DEFAULT_WHEREISIT_URL = "https://whereisit-coral.vercel.app/api/finance/income";

export function WhereIsItConfigModal({
  open,
  onClose,
  onSaved,
  brandId,
  brandName,
}: {
  open: boolean;
  onClose: () => void;
  onSaved?: (cfg: SafeWhereIsItConfigClient) => void;
  brandId?: string;
  brandName?: string;
}) {
  const isWhereIsIt = !brandName || brandName.toLowerCase().includes("whereisit");
  const defaultPlaceholder = isWhereIsIt
    ? DEFAULT_WHEREISIT_URL
    : "https://api-brand-anda.com/api/finance/income";

  const [apiUrl, setApiUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [status, setStatus] = useState<SafeWhereIsItConfigClient | null>(null);
  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const getUrl = brandId
    ? `/api/integrations/external-income?brandId=${encodeURIComponent(brandId)}`
    : "/api/integrations/whereisit";
  const putUrl = brandId
    ? "/api/integrations/external-income"
    : "/api/integrations/whereisit";
  const testUrl = brandId
    ? "/api/integrations/external-income/test"
    : "/api/integrations/whereisit/test";

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setFeedback(null);
    setApiKey("");

    fetch(getUrl, { cache: "no-store" })
      .then(async (r) => {
        const json = await r.json();
        if (!active) return;
        if (r.ok) {
          const cfg = json as SafeWhereIsItConfigClient;
          setStatus(cfg);
          setApiUrl(cfg.apiUrl || (isWhereIsIt ? DEFAULT_WHEREISIT_URL : ""));
          if (cfg.dbError) {
            setFeedback({ tone: "error", text: `DB Error: ${cfg.dbError}` });
          }
        } else {
          setFeedback({ tone: "error", text: json?.error || "Gagal memuat konfigurasi." });
        }
      })
      .catch(() => {
        if (active) setFeedback({ tone: "error", text: "Gagal memuat konfigurasi dari server." });
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, getUrl, isWhereIsIt]);

  if (!open) return null;

  async function handleTest() {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await fetch(testUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(brandId ? { brandId } : {}),
          apiUrl: apiUrl.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({
          tone: "ok",
          text: json.message || "Tes koneksi berhasil!",
        });
      } else {
        setFeedback({
          tone: "error",
          text: json.error || "Tes koneksi gagal.",
        });
      }
    } catch {
      setFeedback({ tone: "error", text: "Gagal menghubungi server untuk tes koneksi." });
    } finally {
      setTesting(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(brandId ? { brandId } : {}),
          apiUrl: apiUrl.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setFeedback({ tone: "error", text: json?.error || "Gagal menyimpan konfigurasi." });
      } else {
        const cfg = json as SafeWhereIsItConfigClient;
        setStatus(cfg);
        setApiUrl(cfg.apiUrl);
        setApiKey("");
        setFeedback({ tone: "ok", text: "Konfigurasi API berhasil disimpan ke database." });
        onSaved?.(cfg);
      }
    } catch {
      setFeedback({ tone: "error", text: "Gagal menyimpan konfigurasi ke server." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-3xl border border-white/15 bg-[#0a1329] p-5 text-white shadow-2xl sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-white">
              Konfigurasi API Income Eksternal{brandName ? ` · ${brandName}` : ""}
            </h3>
            <p className="mt-0.5 text-xs text-blue-200/75">
              URL dan API Key disimpan per brand di database server. API Key tidak pernah dikirim ke browser.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-slate-300 hover:bg-white/10"
          >
            ✕
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <span
              className={`h-2 w-2 rounded-full ${
                status?.configured ? "bg-emerald-400" : "bg-amber-400"
              }`}
            />
            <span className="font-semibold text-white">
              {loading
                ? "Memeriksa status…"
                : status?.configured
                ? "Terhubung"
                : "Belum dikonfigurasi"}
            </span>
            {status?.maskedApiKey && (
              <code className="rounded bg-white/10 px-2 py-0.5 text-[11px] text-emerald-200">
                {status.maskedApiKey}
              </code>
            )}
          </div>
          {status?.source && status.source !== "none" && (
            <span className="rounded-full bg-blue-500/20 px-2.5 py-0.5 text-[10px] font-semibold text-blue-200">
              Sumber: {status.source === "database" ? "Database" : "Env Var"}
            </span>
          )}
        </div>

        <form onSubmit={handleSave} className="mt-4 space-y-3.5">
          <label className="block text-xs text-blue-200/80">
            Endpoint Income API URL
            <input
              type="url"
              required
              value={apiUrl}
              onChange={(e) => setApiUrl(e.target.value)}
              placeholder={defaultPlaceholder}
              className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
          </label>

          <label className="block text-xs text-blue-200/80">
            Finance API Key (Header X-API-Key)
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                status?.hasApiKey
                  ? `Biarkan kosong untuk tetap pakai key (${status.maskedApiKey})`
                  : "Masukkan X-API-Key (mis. wsi_fin_...)"
              }
              autoComplete="new-password"
              className="mt-1 w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs text-white placeholder:text-slate-500"
            />
          </label>

          {feedback && (
            <div
              className={`rounded-2xl border px-3.5 py-2.5 text-xs ${
                feedback.tone === "ok"
                  ? "border-emerald-400/30 bg-emerald-950/40 text-emerald-200"
                  : "border-rose-400/30 bg-rose-950/40 text-rose-200"
              }`}
            >
              {feedback.text}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={handleTest}
              disabled={testing || saving || loading}
              className="rounded-xl border border-blue-400/30 bg-blue-500/15 px-3.5 py-2 text-xs font-semibold text-blue-200 transition hover:bg-blue-500/25 disabled:opacity-50"
            >
              {testing ? "Mengetes…" : "Tes Koneksi"}
            </button>
            <button
              type="submit"
              disabled={saving || testing || loading}
              className="rounded-xl bg-gradient-to-r from-emerald-500 to-emerald-600 px-4 py-2 text-xs font-bold text-white shadow-lg shadow-emerald-600/25 transition hover:from-emerald-400 hover:to-emerald-500 disabled:opacity-50"
            >
              {saving ? "Menyimpan…" : "Simpan Konfigurasi"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

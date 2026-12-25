"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";

export default function AcceptInvitePage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const token = typeof params?.token === "string" ? params.token : "";

  const [loading, setLoading] = useState(true);
  const [valid, setValid] = useState(false);
  const [memberName, setMemberName] = useState("");
  const [invitedEmail, setInvitedEmail] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      setErrorMsg("Token undangan tidak ditemukan.");
      return;
    }
    fetch(`/api/invitations/verify?token=${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (r) => {
        const data = (await r.json().catch(() => ({}))) as {
          valid?: boolean;
          memberName?: string;
          invitedEmail?: string;
          expiresAt?: string;
          error?: string;
        };
        if (r.ok && data.valid) {
          setValid(true);
          setMemberName(data.memberName ?? "");
          setInvitedEmail(data.invitedEmail ?? "");
          setExpiresAt(data.expiresAt ?? "");
        } else {
          setValid(false);
          setErrorMsg(data.error || "Link undangan tidak valid atau sudah kedaluwarsa.");
        }
      })
      .catch(() => setErrorMsg("Gagal memverifikasi undangan."))
      .finally(() => setLoading(false));
  }, [token]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg("");
    if (password.length < 8) {
      setErrorMsg("Kata sandi minimal 8 karakter.");
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg("Konfirmasi kata sandi tidak cocok.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; email?: string };
      if (!res.ok) {
        setErrorMsg(data.error || "Gagal mengaktifkan akun.");
        return;
      }
      setDone(true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden p-4">
      <div className="pointer-events-none absolute -top-32 left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-blue-500/30 blur-3xl" />
      <div className="finora-surface relative w-full max-w-md rounded-3xl p-6 text-white sm:p-7">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-400 to-blue-700 text-base font-black text-white shadow-lg shadow-blue-600/35 ring-1 ring-white/25">
            V
          </div>
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-widest text-blue-300">
              PT Vektora Teknologi Nusantara
            </p>
            <h1 className="text-lg font-black tracking-tight text-white">Aktivasi Akun Tim</h1>
          </div>
        </div>

        {loading ? (
          <p className="mt-6 text-xs text-blue-200">Memverifikasi tautan undangan…</p>
        ) : done ? (
          <div className="mt-6 space-y-4">
            <div className="rounded-2xl border border-emerald-400/30 bg-emerald-500/15 p-4 text-xs text-emerald-100">
              <p className="font-bold text-emerald-200">Akun Berhasil Diaktifkan!</p>
              <p className="mt-1 leading-relaxed">
                Email <b>{invitedEmail}</b> sekarang aktif pada profil <b>{memberName}</b>. Semua
                riwayat profil, fee split, dan slip gaji Anda tetap terhubung.
              </p>
            </div>
            <button
              type="button"
              onClick={() => router.push("/login")}
              className="w-full rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-lg shadow-blue-600/30 hover:bg-blue-500"
            >
              Masuk ke Vektora Finance
            </button>
          </div>
        ) : !valid ? (
          <div className="mt-6 space-y-4">
            <div className="rounded-2xl border border-rose-400/30 bg-rose-500/15 p-4 text-xs text-rose-100">
              <p className="font-bold text-rose-200">Undangan Tidak Berlaku</p>
              <p className="mt-1">{errorMsg}</p>
            </div>
            <button
              type="button"
              onClick={() => router.push("/login")}
              className="w-full rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-semibold text-white hover:bg-white/10"
            >
              Kembali ke Halaman Login
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 text-xs">
              <p className="text-slate-300">
                Member: <b className="text-white">{memberName}</b>
              </p>
              <p className="mt-1 text-slate-300">
                Email Aktif Baru: <b className="text-emerald-300">{invitedEmail}</b>
              </p>
              {expiresAt && (
                <p className="mt-1 text-[11px] text-slate-400">
                  Berlaku s/d {expiresAt.slice(0, 10)} (sekali pakai)
                </p>
              )}
            </div>

            <label className="block text-xs">
              <span className="font-semibold text-blue-200">Buat Kata Sandi Baru</span>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Minimal 8 karakter"
                className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/30 px-3.5 py-2.5 text-xs text-white outline-none focus:border-blue-400"
              />
            </label>

            <label className="block text-xs">
              <span className="font-semibold text-blue-200">Konfirmasi Kata Sandi</span>
              <input
                type="password"
                required
                minLength={8}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Ulangi kata sandi"
                className="mt-1.5 w-full rounded-xl border border-white/15 bg-black/30 px-3.5 py-2.5 text-xs text-white outline-none focus:border-blue-400"
              />
            </label>

            {errorMsg && (
              <p className="rounded-xl border border-rose-400/30 bg-rose-500/15 px-3 py-2 text-xs text-rose-200">
                {errorMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-xl bg-gradient-to-r from-blue-500 to-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-lg shadow-blue-600/30 hover:from-blue-400 hover:to-blue-500 disabled:opacity-50"
            >
              {submitting ? "Mengaktifkan Akun…" : "Simpan Kata Sandi & Aktifkan Akun"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

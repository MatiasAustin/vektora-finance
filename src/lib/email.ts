import nodemailer from "nodemailer";
import type { SupabaseClient } from "@supabase/supabase-js";

const EMAIL_SETTINGS_KEY = "email_config";

export type EmailProvider = "resend" | "smtp";

export interface EmailServerConfig {
  provider: EmailProvider;
  fromEmail: string;
  resendApiKey: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  smtpSecure: boolean;
}

export interface SafeEmailConfig {
  configured: boolean;
  provider: EmailProvider | null;
  fromEmail: string;
  maskedSecret: string | null;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpSecure: boolean;
  source: "database" | "env" | "none";
}

export function isDummyEmail(email: string | null | undefined): boolean {
  const v = (email ?? "").trim().toLowerCase();
  if (!v || !v.includes("@")) return true;
  const domain = v.split("@")[1] ?? "";
  if (
    domain === "vektora.id" ||
    domain === "example.com" ||
    domain === "example.org" ||
    domain === "example.net" ||
    domain.endsWith(".local") ||
    domain.endsWith(".invalid") ||
    domain.endsWith(".test")
  ) {
    return true;
  }
  if (/^(dummy|fake|test\d*)[@._-]/.test(v)) return true;
  return false;
}

function maskSecret(val: string): string | null {
  const v = val.trim();
  if (!v) return null;
  if (v.length <= 8) return "••••••••";
  return `${v.slice(0, 4)}••••${v.slice(-4)}`;
}

export async function getEmailServerConfig(
  adminDb: SupabaseClient | null
): Promise<{ config: EmailServerConfig; source: "database" | "env" | "none" }> {
  let dbVal: Partial<EmailServerConfig> | null = null;
  if (adminDb) {
    const { data } = await adminDb
      .from("app_settings")
      .select("value")
      .eq("key", EMAIL_SETTINGS_KEY)
      .maybeSingle();
    if (data?.value && typeof data.value === "object") {
      dbVal = data.value as Partial<EmailServerConfig>;
    }
  }

  const envResend = (process.env.RESEND_API_KEY ?? "").trim();
  const envSmtpHost = (process.env.SMTP_HOST ?? "").trim();
  const envSmtpPort = Number(process.env.SMTP_PORT || 587);
  const envSmtpUser = (process.env.SMTP_USER ?? "").trim();
  const envSmtpPass = (process.env.SMTP_PASS ?? "").trim();
  const envFrom = (process.env.EMAIL_FROM ?? "").trim();

  const dbResend = (dbVal?.resendApiKey ?? "").trim();
  const dbSmtpHost = (dbVal?.smtpHost ?? "").trim();
  const dbSmtpUser = (dbVal?.smtpUser ?? "").trim();
  const dbSmtpPass = (dbVal?.smtpPass ?? "").trim();
  const dbFrom = (dbVal?.fromEmail ?? "").trim();

  const hasDb = Boolean(dbResend || (dbSmtpHost && dbSmtpUser && dbSmtpPass));
  const hasEnv = Boolean(envResend || (envSmtpHost && envSmtpUser && envSmtpPass));

  const provider: EmailProvider =
    dbVal?.provider === "smtp" || dbVal?.provider === "resend"
      ? dbVal.provider
      : dbResend || envResend
      ? "resend"
      : "smtp";

  const config: EmailServerConfig = {
    provider,
    fromEmail: dbFrom || envFrom || (provider === "smtp" ? dbSmtpUser || envSmtpUser : ""),
    resendApiKey: dbResend || envResend,
    smtpHost: dbSmtpHost || envSmtpHost,
    smtpPort: Number(dbVal?.smtpPort || envSmtpPort || 587),
    smtpUser: dbSmtpUser || envSmtpUser,
    smtpPass: dbSmtpPass || envSmtpPass,
    smtpSecure:
      typeof dbVal?.smtpSecure === "boolean"
        ? dbVal.smtpSecure
        : Number(dbVal?.smtpPort || envSmtpPort) === 465,
  };

  return {
    config,
    source: hasDb ? "database" : hasEnv ? "env" : "none",
  };
}

export function toSafeEmailConfig(
  config: EmailServerConfig,
  source: "database" | "env" | "none"
): SafeEmailConfig {
  const configured =
    config.provider === "resend"
      ? Boolean(config.resendApiKey && config.fromEmail)
      : Boolean(config.smtpHost && config.smtpUser && config.smtpPass && config.fromEmail);

  return {
    configured,
    provider: configured || source !== "none" ? config.provider : null,
    fromEmail: config.fromEmail,
    maskedSecret:
      config.provider === "resend"
        ? maskSecret(config.resendApiKey)
        : maskSecret(config.smtpPass),
    smtpHost: config.smtpHost,
    smtpPort: config.smtpPort,
    smtpUser: config.smtpUser,
    smtpSecure: config.smtpSecure,
    source,
  };
}

export async function saveEmailServerConfig(
  adminDb: SupabaseClient,
  input: Partial<EmailServerConfig>,
  updatedBy?: string | null
): Promise<SafeEmailConfig> {
  const { config: existing } = await getEmailServerConfig(adminDb);
  const provider: EmailProvider =
    input.provider === "smtp" || input.provider === "resend" ? input.provider : existing.provider;

  const next: EmailServerConfig = {
    provider,
    fromEmail: typeof input.fromEmail === "string" ? input.fromEmail.trim() : existing.fromEmail,
    resendApiKey:
      typeof input.resendApiKey === "string" && input.resendApiKey.trim()
        ? input.resendApiKey.trim()
        : existing.resendApiKey,
    smtpHost: typeof input.smtpHost === "string" ? input.smtpHost.trim() : existing.smtpHost,
    smtpPort:
      input.smtpPort !== undefined && Number.isFinite(Number(input.smtpPort))
        ? Number(input.smtpPort)
        : existing.smtpPort || 587,
    smtpUser: typeof input.smtpUser === "string" ? input.smtpUser.trim() : existing.smtpUser,
    smtpPass:
      typeof input.smtpPass === "string" && input.smtpPass.trim()
        ? input.smtpPass.trim()
        : existing.smtpPass,
    smtpSecure:
      typeof input.smtpSecure === "boolean"
        ? input.smtpSecure
        : Number(input.smtpPort || existing.smtpPort) === 465,
  };

  const { error } = await adminDb.from("app_settings").upsert(
    {
      key: EMAIL_SETTINGS_KEY,
      value: next,
      updated_at: new Date().toISOString(),
      updated_by: updatedBy ?? null,
    },
    { onConflict: "key" }
  );
  if (error) throw new Error(error.message);

  return toSafeEmailConfig(next, "database");
}

export async function sendTransactionalEmail(
  adminDb: SupabaseClient,
  params: { to: string; subject: string; html: string; text: string }
): Promise<{ ok: true; messageId?: string } | { ok: false; error: string }> {
  const { config } = await getEmailServerConfig(adminDb);

  if (config.provider === "resend") {
    if (!config.resendApiKey || !config.fromEmail) {
      return {
        ok: false,
        error:
          "Pengirim email (Resend) belum dikonfigurasi lengkap. Atur From Email & Resend API Key di Settings Admin (atau env Vercel RESEND_API_KEY & EMAIL_FROM).",
      };
    }
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.resendApiKey}`,
      },
      body: JSON.stringify({
        from: config.fromEmail,
        to: [params.to],
        subject: params.subject,
        html: params.html,
        text: params.text,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { id?: string; message?: string; error?: string };
    if (!res.ok) {
      return {
        ok: false,
        error: data.message || data.error || `Resend error HTTP ${res.status}`,
      };
    }
    return { ok: true, messageId: data.id };
  }

  if (!config.smtpHost || !config.smtpUser || !config.smtpPass || !config.fromEmail) {
    return {
      ok: false,
      error:
        "Pengirim email belum dikonfigurasi. Atur Resend atau SMTP di Settings Admin (atau env Vercel RESEND_API_KEY / SMTP_HOST, SMTP_USER, SMTP_PASS, EMAIL_FROM).",
    };
  }

  try {
    const transporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort || 587,
      secure: config.smtpSecure,
      auth: {
        user: config.smtpUser,
        pass: config.smtpPass,
      },
    });
    const info = await transporter.sendMail({
      from: config.fromEmail,
      to: params.to,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });
    return { ok: true, messageId: info.messageId };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Gagal mengirim email via SMTP.",
    };
  }
}

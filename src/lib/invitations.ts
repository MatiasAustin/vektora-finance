import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isDummyEmail, sendTransactionalEmail } from "@/lib/email";
import type { EmployeeRow, Profile } from "@/lib/types";

const INVITES_FALLBACK_KEY = "member_invitations";
const DEFAULT_EXPIRY_DAYS = 7;

export type InvitationRecordStatus = "pending" | "accepted" | "expired" | "revoked";
export type MemberInvitationDisplayStatus =
  | "belum_diundang"
  | "terkirim"
  | "diterima"
  | "kedaluwarsa";

export interface MemberInvitationRow {
  id: string;
  profile_id: string | null;
  employee_id: string | null;
  member_name: string;
  invited_email: string;
  previous_email: string | null;
  token_hash: string;
  status: InvitationRecordStatus;
  expires_at: string;
  sent_at: string;
  accepted_at: string | null;
  created_by: string | null;
  created_at: string;
}

export interface TeamMemberInvitationView {
  memberKey: string;
  profileId: string | null;
  employeeId: string | null;
  name: string;
  role: string;
  currentEmail: string | null;
  isDummyEmail: boolean;
  hasRealEmail: boolean;
  invitationStatus: MemberInvitationDisplayStatus;
  invitedEmail: string | null;
  sentAt: string | null;
  expiresAt: string | null;
  acceptedAt: string | null;
  active: boolean;
}

function isMissingTableError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const code = err.code ?? "";
  const msg = (err.message ?? "").toLowerCase();
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("could not find the table")
  );
}

function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function isValidEmailFormat(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

async function readAllInvitations(adminDb: SupabaseClient): Promise<MemberInvitationRow[]> {
  const { data, error } = await adminDb
    .from("member_invitations")
    .select("*")
    .order("created_at", { ascending: false });
  if (!error) return (data ?? []) as MemberInvitationRow[];
  if (!isMissingTableError(error)) throw new Error(error.message);

  const { data: setting } = await adminDb
    .from("app_settings")
    .select("value")
    .eq("key", INVITES_FALLBACK_KEY)
    .maybeSingle();
  const val = setting?.value as { items?: MemberInvitationRow[] } | null;
  const items = Array.isArray(val?.items) ? val.items : [];
  return [...items].sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
}

async function writeFallbackInvitations(
  adminDb: SupabaseClient,
  items: MemberInvitationRow[]
): Promise<void> {
  const { error } = await adminDb.from("app_settings").upsert(
    {
      key: INVITES_FALLBACK_KEY,
      value: { items },
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" }
  );
  if (error) throw new Error(error.message);
}

async function insertInvitationRow(
  adminDb: SupabaseClient,
  row: MemberInvitationRow
): Promise<void> {
  const { error } = await adminDb.from("member_invitations").insert(row);
  if (!error) return;
  if (!isMissingTableError(error)) throw new Error(error.message);

  const items = await readAllInvitations(adminDb);
  await writeFallbackInvitations(adminDb, [row, ...items]);
}

async function updateInvitationRow(
  adminDb: SupabaseClient,
  id: string,
  patch: Partial<MemberInvitationRow>
): Promise<void> {
  const { error } = await adminDb.from("member_invitations").update(patch).eq("id", id);
  if (!error) return;
  if (!isMissingTableError(error)) throw new Error(error.message);

  const items = await readAllInvitations(adminDb);
  const next = items.map((i) => (i.id === id ? { ...i, ...patch } : i));
  await writeFallbackInvitations(adminDb, next);
}

async function revokePendingInvitesForMember(
  adminDb: SupabaseClient,
  profileId: string | null,
  employeeId: string | null
): Promise<void> {
  const all = await readAllInvitations(adminDb);
  const matching = all.filter(
    (inv) =>
      inv.status === "pending" &&
      ((profileId && inv.profile_id === profileId) ||
        (employeeId && inv.employee_id === employeeId))
  );
  for (const inv of matching) {
    await updateInvitationRow(adminDb, inv.id, { status: "revoked" });
  }
}

export async function listTeamInvitationStatus(
  adminDb: SupabaseClient
): Promise<TeamMemberInvitationView[]> {
  const [{ data: profilesData }, { data: employeesData }, invitations] = await Promise.all([
    adminDb.from("profiles").select("*").order("full_name"),
    adminDb.from("employees").select("*, brands(name)").order("name"),
    readAllInvitations(adminDb),
  ]);

  const profiles = (profilesData ?? []) as Profile[];
  const employees = (employeesData ?? []) as EmployeeRow[];
  const linkedEmployeeIds = new Set(
    profiles.map((p) => p.employee_id).filter((id): id is string => Boolean(id))
  );

  const nowMs = Date.now();

  function computeView(
    profile: Profile | null,
    employee: EmployeeRow | null
  ): TeamMemberInvitationView {
    const profileId = profile?.id ?? null;
    const employeeId = profile?.employee_id ?? employee?.id ?? null;
    const name = profile?.full_name || employee?.name || profile?.email || "Member";
    const role = profile?.role || employee?.role || "karyawan";
    const currentEmail = profile?.email ?? null;
    const dummy = isDummyEmail(currentEmail);

    const memberInvites = invitations.filter(
      (inv) =>
        (profileId && inv.profile_id === profileId) ||
        (employeeId && inv.employee_id === employeeId)
    );
    const latestActiveOrAccepted = memberInvites.find((inv) => inv.status !== "revoked") ?? null;

    let invitationStatus: MemberInvitationDisplayStatus = "belum_diundang";
    if (latestActiveOrAccepted) {
      if (latestActiveOrAccepted.status === "accepted") {
        invitationStatus = "diterima";
      } else if (latestActiveOrAccepted.status === "pending") {
        const expMs = new Date(latestActiveOrAccepted.expires_at).getTime();
        invitationStatus = expMs <= nowMs ? "kedaluwarsa" : "terkirim";
      } else if (latestActiveOrAccepted.status === "expired") {
        invitationStatus = "kedaluwarsa";
      }
    } else if (currentEmail && !dummy) {
      invitationStatus = "diterima";
    }

    return {
      memberKey: profileId ? `profile:${profileId}` : `employee:${employeeId}`,
      profileId,
      employeeId,
      name,
      role,
      currentEmail,
      isDummyEmail: dummy,
      hasRealEmail: Boolean(currentEmail && !dummy),
      invitationStatus,
      invitedEmail: latestActiveOrAccepted?.invited_email ?? null,
      sentAt: latestActiveOrAccepted?.sent_at ?? null,
      expiresAt: latestActiveOrAccepted?.expires_at ?? null,
      acceptedAt: latestActiveOrAccepted?.accepted_at ?? null,
      active: profile ? profile.active : Boolean(employee?.is_active),
    };
  }

  const list: TeamMemberInvitationView[] = profiles.map((p) => {
    const emp = p.employee_id ? employees.find((e) => e.id === p.employee_id) ?? null : null;
    return computeView(p, emp);
  });

  for (const emp of employees) {
    if (!linkedEmployeeIds.has(emp.id)) {
      list.push(computeView(null, emp));
    }
  }

  return list;
}

export async function createAndSendInvitation(
  adminDb: SupabaseClient,
  params: {
    profileId?: string | null;
    employeeId?: string | null;
    email: string;
    originUrl: string;
    expiresInDays?: number;
    createdBy?: string | null;
  }
): Promise<{
  ok: true;
  memberName: string;
  invitedEmail: string;
  status: "terkirim";
  expiresAt: string;
  profileId: string | null;
  employeeId: string | null;
} | { ok: false; error: string }> {
  const invitedEmail = params.email.trim().toLowerCase();
  if (!isValidEmailFormat(invitedEmail)) {
    return { ok: false, error: "Format email tidak valid." };
  }
  if (isDummyEmail(invitedEmail)) {
    return { ok: false, error: "Gunakan email asli, bukan email dummy/placeholder." };
  }

  const profileIdInput = params.profileId?.trim() || null;
  const employeeIdInput = params.employeeId?.trim() || null;
  if (!profileIdInput && !employeeIdInput) {
    return { ok: false, error: "profileId atau employeeId wajib diisi." };
  }

  let targetProfile: Profile | null = null;
  let targetEmployee: EmployeeRow | null = null;

  if (profileIdInput) {
    const { data } = await adminDb
      .from("profiles")
      .select("*")
      .eq("id", profileIdInput)
      .maybeSingle();
    if (!data) return { ok: false, error: "Profil member tidak ditemukan." };
    targetProfile = data as Profile;
  }

  const resolvedEmployeeId = targetProfile?.employee_id ?? employeeIdInput;
  if (resolvedEmployeeId) {
    const { data } = await adminDb
      .from("employees")
      .select("*")
      .eq("id", resolvedEmployeeId)
      .maybeSingle();
    if (data) targetEmployee = data as EmployeeRow;
  }

  if (!targetProfile && resolvedEmployeeId) {
    const { data: linkedProf } = await adminDb
      .from("profiles")
      .select("*")
      .eq("employee_id", resolvedEmployeeId)
      .maybeSingle();
    if (linkedProf) targetProfile = linkedProf as Profile;
  }

  if (!targetProfile && !targetEmployee) {
    return { ok: false, error: "Member atau karyawan tidak ditemukan." };
  }

  // Pastikan email belum dipakai oleh member lain
  const { data: duplicateProfiles } = await adminDb
    .from("profiles")
    .select("id, full_name, email")
    .ilike("email", invitedEmail);

  const conflict = (duplicateProfiles ?? []).find(
    (p: { id: string; full_name: string | null; email: string }) =>
      p.id !== (targetProfile?.id ?? "")
  );
  if (conflict) {
    return {
      ok: false,
      error: `Email ${invitedEmail} sudah digunakan oleh member lain (${conflict.full_name || conflict.email}).`,
    };
  }

  const memberName =
    targetProfile?.full_name || targetEmployee?.name || targetProfile?.email || "Member Vektora";
  const expiryDays = Math.min(Math.max(Number(params.expiresInDays) || DEFAULT_EXPIRY_DAYS, 1), 30);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiryDays * 24 * 60 * 60 * 1000).toISOString();
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashToken(rawToken);
  const inviteUrl = `${params.originUrl.replace(/\/+$/, "")}/invite/${rawToken}`;

  const subject = `Undangan Akun Vektora Finance — ${memberName}`;
  const text = [
    `Halo ${memberName},`,
    "",
    `Anda diundang untuk mengaktifkan email asli (${invitedEmail}) pada akun Vektora Finance Anda.`,
    `Klik tautan sekali pakai berikut untuk membuat kata sandi dan mengaktifkan akun (berlaku ${expiryDays} hari hingga ${expiresAt.slice(0, 10)}):`,
    "",
    inviteUrl,
    "",
    "Jika Anda tidak merasa meminta undangan ini, abaikan email ini.",
    "",
    "Salam,",
    "PT Vektora Teknologi Nusantara",
  ].join("\n");

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#0f172a;color:#e2e8f0;border-radius:12px;">
      <h2 style="margin:0 0 8px;color:#ffffff;">Undangan Vektora Finance</h2>
      <p style="margin:0 0 16px;color:#93c5fd;font-size:13px;">PT Vektora Teknologi Nusantara</p>
      <p style="font-size:14px;line-height:1.6;">Halo <b>${memberName}</b>,</p>
      <p style="font-size:14px;line-height:1.6;">
        Anda diundang untuk mengaktifkan email asli (<b>${invitedEmail}</b>) pada akun Vektora Finance Anda.
        Klik tombol di bawah untuk membuat kata sandi sendiri. Riwayat profil, fee split, dan slip gaji Anda tetap terhubung.
      </p>
      <p style="margin:24px 0;">
        <a href="${inviteUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px;font-size:14px;">
          Aktifkan Akun &amp; Buat Kata Sandi
        </a>
      </p>
      <p style="font-size:12px;color:#94a3b8;line-height:1.5;">
        Tautan ini bersifat sekali pakai dan berlaku selama ${expiryDays} hari (hingga ${expiresAt.slice(0, 10)}).
      </p>
    </div>
  `;

  const emailRes = await sendTransactionalEmail(adminDb, {
    to: invitedEmail,
    subject,
    html,
    text,
  });

  if (!emailRes.ok) {
    return { ok: false, error: `Gagal mengirim email undangan: ${emailRes.error}` };
  }

  await revokePendingInvitesForMember(
    adminDb,
    targetProfile?.id ?? null,
    targetEmployee?.id ?? null
  );

  const row: MemberInvitationRow = {
    id: crypto.randomUUID(),
    profile_id: targetProfile?.id ?? null,
    employee_id: targetEmployee?.id ?? null,
    member_name: memberName,
    invited_email: invitedEmail,
    previous_email: targetProfile?.email ?? null,
    token_hash: tokenHash,
    status: "pending",
    expires_at: expiresAt,
    sent_at: now.toISOString(),
    accepted_at: null,
    created_by: params.createdBy ?? null,
    created_at: now.toISOString(),
  };

  await insertInvitationRow(adminDb, row);

  return {
    ok: true,
    memberName,
    invitedEmail,
    status: "terkirim",
    expiresAt,
    profileId: row.profile_id,
    employeeId: row.employee_id,
  };
}

export async function verifyInvitationToken(
  adminDb: SupabaseClient,
  rawToken: string
): Promise<{
  valid: boolean;
  memberName?: string;
  invitedEmail?: string;
  expiresAt?: string;
  error?: string;
}> {
  const clean = rawToken.trim();
  if (!clean) return { valid: false, error: "Token undangan tidak valid." };
  const tokenHash = hashToken(clean);
  const all = await readAllInvitations(adminDb);
  const inv = all.find((i) => i.token_hash === tokenHash);
  if (!inv) return { valid: false, error: "Link undangan tidak ditemukan." };
  if (inv.status === "accepted") {
    return { valid: false, error: "Link undangan ini sudah pernah digunakan." };
  }
  if (inv.status === "revoked") {
    return { valid: false, error: "Link undangan ini sudah digantikan oleh undangan terbaru." };
  }
  if (inv.status === "expired" || new Date(inv.expires_at).getTime() <= Date.now()) {
    if (inv.status === "pending") {
      await updateInvitationRow(adminDb, inv.id, { status: "expired" });
    }
    return { valid: false, error: "Link undangan sudah kedaluwarsa. Minta admin mengirim ulang undangan." };
  }

  return {
    valid: true,
    memberName: inv.member_name,
    invitedEmail: inv.invited_email,
    expiresAt: inv.expires_at,
  };
}

export async function acceptInvitationToken(
  adminDb: SupabaseClient,
  rawToken: string,
  password: string
): Promise<{ ok: true; email: string; memberName: string } | { ok: false; error: string }> {
  const clean = rawToken.trim();
  if (!clean) return { ok: false, error: "Token undangan tidak valid." };
  if (!password || password.length < 8) {
    return { ok: false, error: "Kata sandi minimal 8 karakter." };
  }

  const tokenHash = hashToken(clean);
  const all = await readAllInvitations(adminDb);
  const inv = all.find((i) => i.token_hash === tokenHash);
  if (!inv) return { ok: false, error: "Link undangan tidak ditemukan." };
  if (inv.status === "accepted") {
    return { ok: false, error: "Link undangan ini sudah pernah digunakan." };
  }
  if (inv.status === "revoked") {
    return { ok: false, error: "Link undangan ini sudah tidak berlaku." };
  }
  if (inv.status === "expired" || new Date(inv.expires_at).getTime() <= Date.now()) {
    if (inv.status === "pending") {
      await updateInvitationRow(adminDb, inv.id, { status: "expired" });
    }
    return { ok: false, error: "Link undangan sudah kedaluwarsa." };
  }

  // Re-check email uniqueness
  const { data: dupProfiles } = await adminDb
    .from("profiles")
    .select("id, full_name, email")
    .ilike("email", inv.invited_email);
  const conflict = (dupProfiles ?? []).find(
    (p: { id: string }) => p.id !== (inv.profile_id ?? "")
  );
  if (conflict) {
    return { ok: false, error: `Email ${inv.invited_email} sudah dipakai oleh akun lain.` };
  }

  let finalProfileId = inv.profile_id;

  if (finalProfileId) {
    const { error: authErr } = await adminDb.auth.admin.updateUserById(finalProfileId, {
      email: inv.invited_email,
      password,
      email_confirm: true,
    });
    if (authErr) {
      return { ok: false, error: `Gagal memperbarui akun login: ${authErr.message}` };
    }
    const { error: profErr } = await adminDb
      .from("profiles")
      .update({ email: inv.invited_email })
      .eq("id", finalProfileId);
    if (profErr) {
      return { ok: false, error: `Gagal memperbarui profil: ${profErr.message}` };
    }
  } else {
    // Employee belum punya akun/profil (mis. Kevin) -> buat akun & hubungkan ke employee_id + fee_splits
    let emp: EmployeeRow | null = null;
    if (inv.employee_id) {
      const { data } = await adminDb
        .from("employees")
        .select("*")
        .eq("id", inv.employee_id)
        .maybeSingle();
      if (data) emp = data as EmployeeRow;
    }

    const { data: createdAuth, error: createAuthErr } = await adminDb.auth.admin.createUser({
      email: inv.invited_email,
      password,
      email_confirm: true,
      user_metadata: { full_name: inv.member_name },
    });
    if (createAuthErr || !createdAuth.user) {
      return {
        ok: false,
        error: `Gagal membuat akun login: ${createAuthErr?.message || "unknown error"}`,
      };
    }

    finalProfileId = createdAuth.user.id;
    const { error: insProfErr } = await adminDb.from("profiles").insert({
      id: finalProfileId,
      email: inv.invited_email,
      full_name: inv.member_name,
      role: emp?.is_management ? "management" : "karyawan",
      brand_ids: emp?.brand_id ? [emp.brand_id] : null,
      employee_id: inv.employee_id ?? null,
      active: true,
    });
    if (insProfErr) {
      return { ok: false, error: `Gagal menyimpan profil: ${insProfErr.message}` };
    }

    // Hubungkan recipient fee_splits yang memiliki employee_id yang sama agar profile_id terisi
    if (inv.employee_id) {
      const { data: splits } = await adminDb.from("fee_splits").select("id, management_fee_recipients, dividend_recipients");
      for (const sp of splits ?? []) {
        let changed = false;
        const mgmt = Array.isArray(sp.management_fee_recipients)
          ? sp.management_fee_recipients.map((r: Record<string, unknown>) => {
              if (r.employee_id === inv.employee_id && !r.profile_id) {
                changed = true;
                return { ...r, profile_id: finalProfileId };
              }
              return r;
            })
          : sp.management_fee_recipients;
        const div = Array.isArray(sp.dividend_recipients)
          ? sp.dividend_recipients.map((r: Record<string, unknown>) => {
              if (r.employee_id === inv.employee_id && !r.profile_id) {
                changed = true;
                return { ...r, profile_id: finalProfileId };
              }
              return r;
            })
          : sp.dividend_recipients;
        if (changed) {
          await adminDb
            .from("fee_splits")
            .update({ management_fee_recipients: mgmt, dividend_recipients: div })
            .eq("id", sp.id);
        }
      }
    }
  }

  await updateInvitationRow(adminDb, inv.id, {
    status: "accepted",
    accepted_at: new Date().toISOString(),
    profile_id: finalProfileId,
  });

  return {
    ok: true,
    email: inv.invited_email,
    memberName: inv.member_name,
  };
}

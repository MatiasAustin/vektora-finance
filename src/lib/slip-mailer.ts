import type { SupabaseClient } from "@supabase/supabase-js";
import { isDummyEmail, sendTransactionalEmail } from "@/lib/email";
import { formatDateID, formatIDR } from "@/lib/format";
import {
  aggregateFeeSplitByPerson,
  latestFeeSplitsByBrand,
  summarize,
  type Brand,
  type FeeSplitRow,
  type Payslip,
  type Profile,
  type TransactionRow,
} from "@/lib/types";

export interface SlipSendReportItem {
  name: string;
  email: string | null;
  amount: number;
  reason?: string;
}

export interface SlipSendResult {
  type: "management_fee" | "payslip";
  sent: SlipSendReportItem[];
  failed: SlipSendReportItem[];
  skipped: SlipSendReportItem[];
}

export async function sendManagementFeeSlips(
  adminDb: SupabaseClient,
  params: {
    brandId?: string;
    startDate?: string;
    endDate?: string;
    profileId?: string;
    memberKey?: string;
    sendAll?: boolean;
  }
): Promise<SlipSendResult> {
  const brandId = params.brandId && params.brandId !== "all" ? params.brandId.trim() : "";
  const startDate = params.startDate?.trim() || "";
  const endDate = params.endDate?.trim() || "";

  let txnQuery = adminDb.from("transactions").select("*").limit(5000);
  if (brandId) txnQuery = txnQuery.eq("brand_id", brandId);
  if (startDate) txnQuery = txnQuery.gte("txn_date", startDate);
  if (endDate) txnQuery = txnQuery.lte("txn_date", endDate);

  const [{ data: txnsData }, { data: splitsData }, { data: brandsData }, { data: profilesData }] =
    await Promise.all([
      txnQuery,
      adminDb.from("fee_splits").select("*, brands(name)").order("effective_from", { ascending: false }),
      adminDb.from("brands").select("*").eq("is_active", true),
      adminDb.from("profiles").select("*"),
    ]);

  const txns = (txnsData ?? []) as TransactionRow[];
  const allSplits = latestFeeSplitsByBrand((splitsData ?? []) as FeeSplitRow[]);
  const targetSplits = brandId ? allSplits.filter((s) => s.brand_id === brandId) : allSplits;
  const brands = (brandsData ?? []) as Brand[];
  const profiles = (profilesData ?? []) as Profile[];
  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const profileByEmpId = new Map(
    profiles.filter((p) => p.employee_id).map((p) => [p.employee_id!, p])
  );

  const items = targetSplits.map((sp) => {
    const bName = brands.find((b) => b.id === sp.brand_id)?.name ?? sp.brands?.name ?? "Brand";
    const netProfit = summarize(txns.filter((t) => t.brand_id === sp.brand_id)).operatingProfit;
    return { brandName: bName, netProfit, split: sp };
  });

  const aggregated = aggregateFeeSplitByPerson(items, profiles, {
    includeDividendInTotal: false,
  }).filter((p) => p.managementFeeTotal > 0);

  let targets = aggregated;
  if (!params.sendAll) {
    if (params.profileId) {
      targets = aggregated.filter((p) => p.profileId === params.profileId);
    } else if (params.memberKey) {
      targets = aggregated.filter((p) => p.key === params.memberKey);
    }
  }

  const periodLabel =
    startDate || endDate
      ? `${startDate ? formatDateID(startDate) : "Awal"} s/d ${endDate ? formatDateID(endDate) : "Sekarang"}`
      : "Kumulatif";
  const scopeLabel = brandId
    ? brands.find((b) => b.id === brandId)?.name ?? "Brand"
    : "Semua Brand (PT Vektora)";

  const sent: SlipSendReportItem[] = [];
  const failed: SlipSendReportItem[] = [];
  const skipped: SlipSendReportItem[] = [];

  for (const person of targets) {
    let resolvedProfile = person.profileId ? profileById.get(person.profileId) : undefined;
    if (!resolvedProfile) {
      // Fallback: cocokkan nama di profiles atau employee_id pada fee_splits
      for (const sp of targetSplits) {
        const matchRec = (sp.management_fee_recipients ?? []).find(
          (r) => r.name.trim().toLowerCase() === person.displayName.trim().toLowerCase()
        );
        if (matchRec?.employee_id && profileByEmpId.has(matchRec.employee_id)) {
          resolvedProfile = profileByEmpId.get(matchRec.employee_id);
          break;
        }
      }
    }

    const email = resolvedProfile?.email ?? null;
    if (!email || isDummyEmail(email)) {
      skipped.push({
        name: person.displayName,
        email,
        amount: person.managementFeeTotal,
        reason: email ? "Email masih dummy/internal (@vektora.id)" : "Belum memiliki profil/email",
      });
      continue;
    }

    const feeRoles = person.roles.filter((r) => r.kind === "management_fee");
    const roleLinesText = feeRoles
      .map((r) => `- ${r.roleName} (${r.brandName}, ${r.pct}%): ${formatIDR(r.amount)}`)
      .join("\n");
    const roleLinesHtml = feeRoles
      .map(
        (r) =>
          `<tr><td style="padding:6px 0;border-bottom:1px solid #1e293b;">${r.roleName} (${r.brandName} · ${r.pct}%)</td><td style="padding:6px 0;border-bottom:1px solid #1e293b;text-align:right;font-weight:bold;">${formatIDR(r.amount)}</td></tr>`
      )
      .join("");

    const subject = `Slip Management Fee — ${person.displayName} (${scopeLabel} · ${periodLabel})`;
    const text = [
      `SLIP MANAGEMENT FEE — PT VEKTORA TEKNOLOGI NUSANTARA`,
      `Penerima: ${person.displayName}`,
      `Brand: ${scopeLabel}`,
      `Periode: ${periodLabel}`,
      "",
      `Rincian Management Fee:`,
      roleLinesText,
      "",
      `Total Diterima: ${formatIDR(person.managementFeeTotal)}`,
    ].join("\n");

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:580px;margin:0 auto;padding:24px;background:#0f172a;color:#e2e8f0;border-radius:12px;">
        <h2 style="margin:0 0 4px;color:#ffffff;">Slip Management Fee</h2>
        <p style="margin:0 0 16px;color:#93c5fd;font-size:13px;">PT Vektora Teknologi Nusantara · ${scopeLabel}</p>
        <p style="margin:0 0 4px;font-size:14px;">Penerima: <b>${person.displayName}</b></p>
        <p style="margin:0 0 16px;font-size:13px;color:#94a3b8;">Periode: ${periodLabel}</p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">
          ${roleLinesHtml}
        </table>
        <div style="background:#1e293b;padding:12px 16px;border-radius:8px;display:flex;justify-content:space-between;font-size:15px;">
          <span>Total Diterima</span>
          <b style="color:#34d399;">&nbsp;${formatIDR(person.managementFeeTotal)}</b>
        </div>
      </div>
    `;

    const res = await sendTransactionalEmail(adminDb, { to: email, subject, html, text });
    if (res.ok) {
      sent.push({ name: person.displayName, email, amount: person.managementFeeTotal });
    } else {
      failed.push({
        name: person.displayName,
        email,
        amount: person.managementFeeTotal,
        reason: res.error,
      });
    }
  }

  return { type: "management_fee", sent, failed, skipped };
}

export async function sendPayslipsByEmail(
  adminDb: SupabaseClient,
  params: {
    payslipId?: string;
    brandId?: string;
    period?: string;
    sendAll?: boolean;
  }
): Promise<SlipSendResult> {
  const [{ data: slipsData }, { data: profilesData }, { data: brandsData }] = await Promise.all([
    adminDb
      .from("payslips")
      .select("*, employees(name, role, team, brand_id, is_management), payroll_periods(period, brand_id)")
      .limit(1000),
    adminDb.from("profiles").select("*"),
    adminDb.from("brands").select("id, name"),
  ]);

  const allSlips = (slipsData ?? []) as Payslip[];
  const profiles = (profilesData ?? []) as Profile[];
  const brandNameById = new Map(
    (brandsData ?? []).map((b: { id: string; name: string }) => [b.id, b.name])
  );
  const profileByEmpId = new Map(
    profiles.filter((p) => p.employee_id).map((p) => [p.employee_id!, p])
  );
  const profileByName = new Map(
    profiles
      .filter((p) => p.full_name)
      .map((p) => [p.full_name!.trim().toLowerCase(), p])
  );

  let targets = allSlips;
  if (params.payslipId) {
    targets = allSlips.filter((s) => s.id === params.payslipId);
  } else {
    if (params.brandId && params.brandId !== "all") {
      targets = targets.filter(
        (s) =>
          s.payroll_periods?.brand_id === params.brandId ||
          s.employees?.brand_id === params.brandId
      );
    }
    if (params.period) {
      targets = targets.filter((s) => s.payroll_periods?.period === params.period);
    }
  }

  const sent: SlipSendReportItem[] = [];
  const failed: SlipSendReportItem[] = [];
  const skipped: SlipSendReportItem[] = [];

  for (const slip of targets) {
    const empName = slip.employees?.name ?? slip.employee_name ?? "Karyawan";
    const resolvedProfile =
      (slip.employee_id ? profileByEmpId.get(slip.employee_id) : undefined) ??
      profileByName.get(empName.trim().toLowerCase());
    const email = resolvedProfile?.email ?? null;

    if (!email || isDummyEmail(email)) {
      skipped.push({
        name: empName,
        email,
        amount: slip.net_pay,
        reason: email ? "Email masih dummy/internal (@vektora.id)" : "Belum memiliki email/akun aktif",
      });
      continue;
    }

    const period = slip.payroll_periods?.period ?? "-";
    const bId = slip.payroll_periods?.brand_id ?? slip.employees?.brand_id ?? "";
    const brandName = brandNameById.get(bId) ?? "PT Vektora";
    const allowances = Array.isArray(slip.allowances) ? slip.allowances : [];
    const deductions = Array.isArray(slip.deductions) ? slip.deductions : [];

    const subject = `Slip Gaji ${period} — ${empName} (${brandName})`;
    const text = [
      `SLIP GAJI — PT VEKTORA TEKNOLOGI NUSANTARA`,
      `Nama: ${empName}`,
      `Jabatan: ${slip.employees?.role ?? "-"}`,
      `Brand: ${brandName}`,
      `Periode: ${period}`,
      "",
      `Gaji Pokok: ${formatIDR(slip.base_salary)}`,
      ...allowances.map((a) => `+ ${a.label}: ${formatIDR(a.amount)}`),
      ...deductions.map((d) => `- ${d.label}: ${formatIDR(d.amount)}`),
      "",
      `Take-Home Pay: ${formatIDR(slip.net_pay)}`,
      `Status: ${slip.status === "sudah_dibayar" ? "Sudah Dibayar" : "Belum Dibayar"}`,
    ].join("\n");

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#0f172a;color:#e2e8f0;border-radius:12px;">
        <h2 style="margin:0 0 4px;color:#ffffff;">Slip Gaji — ${period}</h2>
        <p style="margin:0 0 16px;color:#93c5fd;font-size:13px;">PT Vektora Teknologi Nusantara · ${brandName}</p>
        <p style="margin:0 0 4px;font-size:14px;">Nama: <b>${empName}</b> (${slip.employees?.role ?? "-"})</p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;margin:16px 0;">
          <tr><td style="padding:6px 0;border-bottom:1px solid #1e293b;">Gaji Pokok</td><td style="padding:6px 0;border-bottom:1px solid #1e293b;text-align:right;">${formatIDR(slip.base_salary)}</td></tr>
          ${allowances
            .map(
              (a) =>
                `<tr><td style="padding:6px 0;border-bottom:1px solid #1e293b;">+ ${a.label}</td><td style="padding:6px 0;border-bottom:1px solid #1e293b;text-align:right;color:#34d399;">${formatIDR(a.amount)}</td></tr>`
            )
            .join("")}
          ${deductions
            .map(
              (d) =>
                `<tr><td style="padding:6px 0;border-bottom:1px solid #1e293b;">- ${d.label}</td><td style="padding:6px 0;border-bottom:1px solid #1e293b;text-align:right;color:#fb7185;">-${formatIDR(d.amount)}</td></tr>`
            )
            .join("")}
        </table>
        <div style="background:#1e293b;padding:12px 16px;border-radius:8px;font-size:15px;">
          <span>Take-Home Pay: </span>
          <b style="color:#34d399;">${formatIDR(slip.net_pay)}</b>
        </div>
      </div>
    `;

    const res = await sendTransactionalEmail(adminDb, { to: email, subject, html, text });
    if (res.ok) {
      await adminDb
        .from("payslips")
        .update({ sent_at: new Date().toISOString(), sent_via: "email" })
        .eq("id", slip.id);
      sent.push({ name: empName, email, amount: slip.net_pay });
    } else {
      failed.push({ name: empName, email, amount: slip.net_pay, reason: res.error });
    }
  }

  return { type: "payslip", sent, failed, skipped };
}

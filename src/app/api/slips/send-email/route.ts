import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase, createRouteHandlerSupabase, isSupabaseConfigured } from "@/lib/supabase";
import { sendManagementFeeSlips, sendPayslipsByEmail } from "@/lib/slip-mailer";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

async function authorizeSender(request: NextRequest) {
  if (!isSupabaseConfigured) return { ok: true as const };
  const supabase = createRouteHandlerSupabase(request);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "Sesi login tidak ditemukan." }, { status: 401 }),
    };
  }
  const { data: profile } = await supabase
    .from("profiles")
    .select("role, is_accountant, active")
    .eq("id", user.id)
    .maybeSingle();
  const canSend =
    profile?.active !== false &&
    (profile?.role === "admin" ||
      (profile?.role === "management" && profile?.is_accountant === true));
  if (!canSend) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Hanya Admin atau Accountant yang boleh mengirim slip ke email member." },
        { status: 403 }
      ),
    };
  }
  return { ok: true as const };
}

export async function POST(request: NextRequest) {
  const auth = await authorizeSender(request);
  if (!auth.ok) return auth.response;
  const adminDb = createAdminSupabase();
  if (!adminDb) {
    return NextResponse.json({ error: "Supabase admin client belum terkonfigurasi." }, { status: 500 });
  }
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const type = body.type === "payslip" ? "payslip" : "management_fee";

    if (type === "payslip") {
      const result = await sendPayslipsByEmail(adminDb, {
        payslipId: typeof body.payslipId === "string" ? body.payslipId : undefined,
        brandId: typeof body.brandId === "string" ? body.brandId : undefined,
        period: typeof body.period === "string" ? body.period : undefined,
        sendAll: body.sendAll === true,
      });
      return NextResponse.json(result);
    }

    const result = await sendManagementFeeSlips(adminDb, {
      brandId: typeof body.brandId === "string" ? body.brandId : undefined,
      startDate: typeof body.startDate === "string" ? body.startDate : undefined,
      endDate: typeof body.endDate === "string" ? body.endDate : undefined,
      profileId: typeof body.profileId === "string" ? body.profileId : undefined,
      memberKey: typeof body.memberKey === "string" ? body.memberKey : undefined,
      sendAll: body.sendAll === true,
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Gagal mengirim slip email." },
      { status: 500 }
    );
  }
}

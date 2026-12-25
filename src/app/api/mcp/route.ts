import crypto from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminSupabase } from "@/lib/supabase";
import { extractBearerOrApiKey, getMcpServerConfig } from "@/lib/mcp-server";
import { getExternalIncomeServerConfig, saveExternalIncomeServerConfig } from "@/lib/whereisit-server";
import {
  extractJakartaDate,
  whereIsItSyncTag,
  type WhereIsItIncomeResponse,
} from "@/lib/whereisit";
import {
  deleteUnpaidAccrualsForClosing,
  disburseAnnualDividends,
  listDividendAccruals,
  recordClosingDividendAccruals,
} from "@/lib/dividend-accruals";
import { createAndSendInvitation, listTeamInvitationStatus } from "@/lib/invitations";
import { sendManagementFeeSlips, sendPayslipsByEmail } from "@/lib/slip-mailer";
import {
  getBrandEnvelopeBalances,
  markReserveTransferred,
  recordRetainedEarningsUsage,
} from "@/lib/envelopes";
import {
  accumulateDividendAccruals,
  aggregateFeeSplitByPerson,
  computeFeeSplit,
  findClosedPeriodForDate,
  latestFeeSplitsByBrand,
  summarize,
  type BookClosingRow,
  type DividendAccrualStatus,
  type FeeSplitRow,
  type Profile,
  type TransactionRow,
} from "@/lib/types";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

const MCP_PROTOCOL_VERSION = "2024-11-05";

const TOOLS = [
  {
    name: "list_brands",
    description: "Daftar semua brand aktif di Vektora Finance (WhereIsIt, Moonimo, dll).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_financial_summary",
    description:
      "Hitung ringkasan arus kas & laba (Income, OPEX, Cicilan Hutang, Fee Dibayar, Laba Operasional, Kas Bersih, dan estimasi Pembagian Fee/Dividen) untuk brand dan rentang tanggal tertentu.",
    inputSchema: {
      type: "object",
      properties: {
        brandId: { type: "string", description: "UUID brand (opsional, kosongkan untuk semua brand)" },
        startDate: { type: "string", description: "Tanggal awal YYYY-MM-DD (opsional)" },
        endDate: { type: "string", description: "Tanggal akhir YYYY-MM-DD (opsional)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_transactions",
    description:
      "Cari dan lihat daftar transaksi di Vektora Finance (income, expense, reimburse, hutang, management fee, dividen).",
    inputSchema: {
      type: "object",
      properties: {
        brandId: { type: "string", description: "UUID brand (opsional)" },
        kind: { type: "string", enum: ["income", "expense"], description: "Jenis transaksi (opsional)" },
        category: { type: "string", description: "Filter kategori (opsional)" },
        paymentStatus: { type: "string", enum: ["sudah_dibayar", "belum_reimburse"] },
        startDate: { type: "string", description: "YYYY-MM-DD" },
        endDate: { type: "string", description: "YYYY-MM-DD" },
        search: { type: "string", description: "Kata kunci di deskripsi/ref/notes" },
        limit: { type: "number", description: "Maksimal baris (default 50, max 500)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_transaction",
    description:
      "Catat transaksi baru (income atau expense). Otomatis ditolak jika tanggal masuk periode yang sudah Tutup Buku.",
    inputSchema: {
      type: "object",
      required: ["brandId", "kind", "txnDate", "description", "amount"],
      properties: {
        brandId: { type: "string" },
        kind: { type: "string", enum: ["income", "expense"] },
        txnDate: { type: "string", description: "YYYY-MM-DD" },
        description: { type: "string" },
        amount: { type: "number" },
        category: { type: "string", description: "Mis. Penjualan, Operasional, Management Fee, Dividen" },
        paymentMethod: { type: "string", description: "Mis. Transfer, QRIS, Tunai" },
        paymentStatus: { type: "string", enum: ["sudah_dibayar", "belum_reimburse"] },
        ref: { type: "string" },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "update_transaction",
    description:
      "Ubah transaksi yang ada (mis. memindahkan kategori transfer Management Fee / Dividen dari Operasional). Ditolak jika masuk periode Tutup Buku.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: {
        id: { type: "string", description: "UUID transaksi" },
        category: { type: "string" },
        description: { type: "string" },
        amount: { type: "number" },
        txnDate: { type: "string", description: "YYYY-MM-DD" },
        paymentMethod: { type: "string" },
        paymentStatus: { type: "string", enum: ["sudah_dibayar", "belum_reimburse"] },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_book_closings",
    description: "Lihat arsip periode Tutup Buku beserta snapshot angka yang sudah dikunci.",
    inputSchema: {
      type: "object",
      properties: {
        brandId: { type: "string", description: "UUID brand (opsional)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_book_closing",
    description:
      "Kunci dan buat snapshot Tutup Buku untuk rentang tanggal fleksibel (startDate s.d. cutoffDate) pada suatu brand.",
    inputSchema: {
      type: "object",
      required: ["brandId", "startDate", "cutoffDate"],
      properties: {
        brandId: { type: "string" },
        startDate: { type: "string", description: "YYYY-MM-DD" },
        cutoffDate: { type: "string", description: "YYYY-MM-DD" },
        periodLabel: { type: "string", description: "Label periode, mis. Tutup Buku Okt-Des 2026" },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "fetch_external_income",
    description:
      "Tarik data income eksternal langsung dari API brand (mis. WhereIsIt) tanpa menyimpannya ke pembukuan.",
    inputSchema: {
      type: "object",
      required: ["brandId"],
      properties: {
        brandId: { type: "string" },
        startDate: { type: "string", description: "YYYY-MM-DD (opsional)" },
        endDate: { type: "string", description: "YYYY-MM-DD (opsional)" },
        source: { type: "string", enum: ["all", "store", "strava"] },
        status: { type: "string", enum: ["paid", "pending", "all"] },
        syncMayar: { type: "boolean", description: "Sync status pending Mayar sebelum tarik data" },
        limit: { type: "number", description: "Default 200, max 1000" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "sync_external_income",
    description:
      "Tarik data income eksternal dari API brand dan impor transaksi berstatus bayar ke tabel transactions Vektora Finance (dengan deduplikasi & proteksi Tutup Buku).",
    inputSchema: {
      type: "object",
      required: ["brandId"],
      properties: {
        brandId: { type: "string" },
        startDate: { type: "string", description: "YYYY-MM-DD (opsional)" },
        endDate: { type: "string", description: "YYYY-MM-DD (opsional)" },
        source: { type: "string", enum: ["all", "store", "strava"] },
        status: { type: "string", enum: ["paid", "pending", "all"] },
        syncMayar: { type: "boolean" },
        amountMode: { type: "string", enum: ["net", "paid"], description: "Default net" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_brand",
    description: "Tambah brand baru di Vektora Finance.",
    inputSchema: {
      type: "object",
      required: ["name", "slug"],
      properties: {
        name: { type: "string" },
        slug: { type: "string" },
        segment: { type: "string" },
        description: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "delete_transaction",
    description: "Hapus transaksi berdasarkan ID (otomatis ditolak jika masuk periode Tutup Buku).",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "reimburse_transaction",
    description: "Tandai transaksi belum_reimburse menjadi sudah_dibayar (otomatis ditolak jika masuk periode Tutup Buku).",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "reopen_book_closing",
    description: "Buka kembali (hapus) snapshot Tutup Buku berdasarkan ID closing.",
    inputSchema: {
      type: "object",
      required: ["id"],
      properties: { id: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "set_external_income_config",
    description: "Atur URL & X-API-Key integrasi Income Eksternal untuk suatu brand.",
    inputSchema: {
      type: "object",
      required: ["brandId", "apiUrl"],
      properties: {
        brandId: { type: "string" },
        apiUrl: { type: "string" },
        apiKey: { type: "string", description: "Opsional jika hanya update URL" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_assets",
    description: "Lihat daftar aset & investasi perusahaan/brand.",
    inputSchema: {
      type: "object",
      properties: { brandId: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "create_asset",
    description: "Catat aset baru.",
    inputSchema: {
      type: "object",
      required: ["brandId", "name", "qty", "unitPrice"],
      properties: {
        brandId: { type: "string" },
        name: { type: "string" },
        category: { type: "string" },
        qty: { type: "number" },
        unitPrice: { type: "number" },
        purchasedAt: { type: "string", description: "YYYY-MM-DD" },
        condition: { type: "string" },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_liabilities",
    description: "Lihat daftar hutang & cicilan.",
    inputSchema: {
      type: "object",
      properties: { brandId: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "pay_liability",
    description: "Catat pembayaran cicilan hutang (otomatis membuat transaksi cicilan dan mengurangi remaining_amount).",
    inputSchema: {
      type: "object",
      required: ["liabilityId", "amount", "txnDate"],
      properties: {
        liabilityId: { type: "string" },
        amount: { type: "number" },
        txnDate: { type: "string", description: "YYYY-MM-DD" },
        paymentMethod: { type: "string" },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_employees",
    description: "Lihat daftar karyawan & gaji.",
    inputSchema: {
      type: "object",
      properties: { brandId: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "list_payslips",
    description: "Lihat daftar slip gaji.",
    inputSchema: {
      type: "object",
      properties: {
        brandId: { type: "string" },
        period: { type: "string", description: "YYYY-MM" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_fee_splits_and_dividends",
    description: "Lihat konfigurasi rasio pembagian fee (fee_splits) dan catatan pencairan dividen tahunan (dividend_payouts).",
    inputSchema: {
      type: "object",
      properties: { brandId: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "update_fee_split",
    description:
      "Ubah konfigurasi fee split (penerima management fee, penerima dividen, dan/atau rasio dividen/management fee/laba ditahan) untuk suatu brand.",
    inputSchema: {
      type: "object",
      required: ["brandId"],
      properties: {
        brandId: { type: "string" },
        managementFeeRecipients: {
          type: "array",
          items: {
            type: "object",
            required: ["name", "pct_of_fee"],
            properties: {
              name: { type: "string" },
              pct_of_fee: { type: "number" },
              profile_id: { type: ["string", "null"] },
              employee_id: { type: ["string", "null"] },
            },
            additionalProperties: false,
          },
        },
        dividendRecipients: {
          type: "array",
          items: {
            type: "object",
            required: ["name", "pct_of_dividend"],
            properties: {
              name: { type: "string" },
              pct_of_dividend: { type: "number" },
              profile_id: { type: ["string", "null"] },
              employee_id: { type: ["string", "null"] },
            },
            additionalProperties: false,
          },
        },
        dividendPct: { type: "number" },
        managementFeePct: { type: "number" },
        retainedPct: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "create_employee",
    description:
      "Daftarkan karyawan atau anggota tim management baru untuk suatu brand (menolak duplikat nama pada brand yang sama).",
    inputSchema: {
      type: "object",
      required: ["brandId", "name"],
      properties: {
        brandId: { type: "string" },
        name: { type: "string" },
        role: { type: "string" },
        team: { type: "string" },
        monthlySalary: { type: "number" },
        isFixedCost: { type: "boolean" },
        isManagement: { type: "boolean" },
        isActive: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_dividend_accruals",
    description:
      "Lihat daftar accrual dividen per tutup buku dan akumulasi dividen tercatat per penerima per tahun buku.",
    inputSchema: {
      type: "object",
      properties: {
        brandId: { type: "string" },
        fiscalYear: { type: "number" },
        status: { type: "string", enum: ["tercatat", "cair"] },
      },
      additionalProperties: false,
    },
  },
  {
    name: "record_dividend_accrual",
    description:
      "Catat accrual dividen (status tercatat, cair tahunan) dari sebuah book_closing yang sudah ada (idempoten, tidak mendobelkan).",
    inputSchema: {
      type: "object",
      required: ["bookClosingId"],
      properties: {
        bookClosingId: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "disburse_annual_dividends",
    description:
      "Cairkan seluruh accrual dividen tahunan yang berstatus tercatat untuk sebuah brand & tahun buku: menandai semua accrual tahun itu menjadi cair dan membuat 1 transaksi pengeluaran Dividen.",
    inputSchema: {
      type: "object",
      required: ["brandId", "fiscalYear"],
      properties: {
        brandId: { type: "string" },
        fiscalYear: { type: "number" },
        disbursementDate: { type: "string", description: "YYYY-MM-DD (default hari ini Asia/Jakarta)" },
        paymentMethod: { type: "string" },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "list_team_invitations",
    description:
      "Lihat daftar member tim beserta status email (dummy vs asli) dan status undangan (belum_diundang, terkirim, diterima, kedaluwarsa). Tidak pernah menampilkan token atau link undangan.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "invite_team_member",
    description:
      "Kirim tautan undangan sekali pakai ke email asli member tim agar member membuat kata sandi sendiri dan mengganti email dummy pada akun/profil yang sama. Token dan link hanya dikirim ke email, tidak ditampilkan di response.",
    inputSchema: {
      type: "object",
      required: ["email"],
      properties: {
        profileId: { type: "string" },
        employeeId: { type: "string" },
        email: { type: "string" },
        expiresInDays: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "send_member_slips",
    description:
      "Kirim slip management fee atau slip gaji (payslip) ke email asli member (per member atau semua member yang emailnya sudah asli; email dummy otomatis dilewati dan dilaporkan).",
    inputSchema: {
      type: "object",
      required: ["type"],
      properties: {
        type: { type: "string", enum: ["management_fee", "payslip"] },
        brandId: { type: "string" },
        startDate: { type: "string", description: "YYYY-MM-DD (untuk management_fee)" },
        endDate: { type: "string", description: "YYYY-MM-DD (untuk management_fee)" },
        period: { type: "string", description: "YYYY-MM (untuk payslip)" },
        profileId: { type: "string" },
        memberKey: { type: "string" },
        payslipId: { type: "string" },
        sendAll: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_envelope_balances",
    description:
      "Lihat saldo 4 amplop virtual (Kas Operasional, Cadangan Dividen, Laba Ditahan, Mgmt Fee Belum Dibayar) + Total Kas Buku dan status peringatan tembus cadangan untuk suatu brand.",
    inputSchema: {
      type: "object",
      properties: {
        brandId: { type: "string" },
        brand_id: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "use_retained_earnings",
    description:
      "Catat pemakaian Laba Ditahan untuk suatu brand (mengurangi saldo amplop Laba Ditahan dan menambah Kas Operasional secara virtual).",
    inputSchema: {
      type: "object",
      required: ["amount", "date", "reason"],
      properties: {
        brandId: { type: "string" },
        brand_id: { type: "string" },
        amount: { type: "number" },
        date: { type: "string", description: "YYYY-MM-DD" },
        reason: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mark_reserve_transferred",
    description:
      "Tandai checklist pisah uang ke pocket (PT VTN Deviden & Profit Ditahan) pada sebuah book closing sebagai sudah dipindah.",
    inputSchema: {
      type: "object",
      properties: {
        bookClosingId: { type: "string" },
        book_closing_id: { type: "string" },
        notes: { type: "string" },
      },
      additionalProperties: false,
    },
  },
];

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function jsonRpcError(id: unknown, code: number, message: string, httpStatus = 200) {
  return NextResponse.json(
    { jsonrpc: "2.0", id: id ?? null, error: { code, message } },
    { status: httpStatus, headers: { "Cache-Control": "no-store" } }
  );
}

function toolResult(data: unknown, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

export async function GET() {
  return NextResponse.json(
    {
      name: "vektora-finance-mcp",
      version: "1.0.0",
      protocolVersion: MCP_PROTOCOL_VERSION,
      transport: "streamable-http",
      status: "ok",
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: NextRequest) {
  const adminDb = createAdminSupabase();
  if (!adminDb) {
    return jsonRpcError(
      null,
      -32000,
      "SUPABASE_SECRET_KEY belum diset di environment server. MCP endpoint membutuhkan SUPABASE_SECRET_KEY.",
      503
    );
  }

  const cfg = await getMcpServerConfig(adminDb);
  if (!cfg.enabled) {
    return jsonRpcError(null, -32001, "MCP Server sedang dinonaktifkan oleh Admin.", 403);
  }
  if (!cfg.tokens.length) {
    return jsonRpcError(
      null,
      -32001,
      "Token MCP Server belum dibuat. Buka Pengaturan -> MCP Server di Vektora Finance untuk generate token.",
      401
    );
  }

  const presented = extractBearerOrApiKey(request);
  const authorized =
    Boolean(presented) && cfg.tokens.some((t) => constantTimeEqual(presented, t.apiKey));
  if (!authorized) {
    return jsonRpcError(null, -32001, "Unauthorized: Token MCP tidak valid.", 401);
  }

  let body: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    body = await request.json();
  } catch {
    return jsonRpcError(null, -32700, "Parse error: Body bukan JSON valid.", 400);
  }

  const { id, method, params } = body;

  if (method === "notifications/initialized") {
    return NextResponse.json({ jsonrpc: "2.0", result: {} }, { status: 202 });
  }

  if (method === "ping") {
    return NextResponse.json({ jsonrpc: "2.0", id: id ?? null, result: {} });
  }

  if (method === "initialize") {
    return NextResponse.json({
      jsonrpc: "2.0",
      id: id ?? null,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "vektora-finance-mcp", version: "1.0.0" },
      },
    });
  }

  if (method === "tools/list") {
    return NextResponse.json({
      jsonrpc: "2.0",
      id: id ?? null,
      result: { tools: TOOLS },
    });
  }

  if (method !== "tools/call") {
    return jsonRpcError(id, -32601, `Method tidak didukung: ${String(method)}`);
  }

  const toolName = typeof params?.name === "string" ? params.name : "";
  const args = (params?.arguments && typeof params.arguments === "object"
    ? params.arguments
    : {}) as Record<string, unknown>;

  try {
    switch (toolName) {
      case "list_brands": {
        const { data, error } = await adminDb
          .from("brands")
          .select("id, name, slug, segment, is_active")
          .order("name");
        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ brands: data ?? [] }) });
      }

      case "get_financial_summary": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        const startDate = typeof args.startDate === "string" ? args.startDate.trim() : "";
        const endDate = typeof args.endDate === "string" ? args.endDate.trim() : "";
        const fiscalYear =
          endDate && /^\d{4}/.test(endDate)
            ? Number(endDate.slice(0, 4))
            : new Date().getFullYear();

        let q = adminDb.from("transactions").select("*").limit(5000);
        if (brandId) q = q.eq("brand_id", brandId);
        if (startDate) q = q.gte("txn_date", startDate);
        if (endDate) q = q.lte("txn_date", endDate);

        const [{ data: txns, error: tErr }, { data: splits }, { data: profilesData }, accruals] =
          await Promise.all([
            q,
            adminDb.from("fee_splits").select("*, brands(name)").order("effective_from", { ascending: false }),
            adminDb.from("profiles").select("id, email, full_name, role, brand_ids, employee_id, active"),
            listDividendAccruals(adminDb, { brandId: brandId || undefined, fiscalYear }),
          ]);

        if (tErr) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: tErr.message }, true) });

        const rows = (txns ?? []) as TransactionRow[];
        const summary = summarize(rows);
        const latestSplits = latestFeeSplitsByBrand((splits ?? []) as FeeSplitRow[]);
        const split = brandId ? latestSplits.find((s) => s.brand_id === brandId) : undefined;
        const feeSplit = split ? computeFeeSplit(summary.operatingProfit, split) : null;

        const dividendPaidInPeriod = rows
          .filter((t) => {
            if (t.kind !== "expense" || t.payment_status !== "sudah_dibayar") return false;
            const cat = (t.category ?? "").trim().toLowerCase();
            const ref = (t.ref ?? "").trim().toUpperCase();
            return cat === "dividen" || ref.startsWith("DIV|");
          })
          .reduce((s, t) => s + Number(t.amount || 0), 0);

        const dividendRecorded = {
          total: feeSplit?.dividend ?? 0,
          status: "tercatat_cair_tahunan",
          note: "Dividen tidak dicairkan per periode; dicatat sebagai hak pemegang saham untuk pencairan tahunan.",
          breakdown: feeSplit?.dividendBreakdown ?? [],
        };

        const dividendPaid = {
          total: dividendPaidInPeriod,
        };

        const totalDiterimaPerOrang = split
          ? aggregateFeeSplitByPerson(
              [
                {
                  brandName: (split.brands as { name?: string } | null)?.name ?? "Brand",
                  netProfit: summary.operatingProfit,
                  split,
                },
              ],
              (profilesData ?? []) as Profile[],
              { includeDividendInTotal: false }
            )
              .filter((p) => p.managementFeeTotal > 0)
              .map((p) => ({
                displayName: p.displayName,
                profileId: p.profileId,
                managementFeeTotal: p.managementFeeTotal,
                totalDiterima: p.managementFeeTotal,
                roles: p.roles
                  .filter((r) => r.kind === "management_fee")
                  .map((r) => ({ roleName: r.roleName, pct: r.pct, amount: r.amount })),
              }))
          : [];

        const byRecipient = accumulateDividendAccruals(accruals, {
          brandId: brandId || undefined,
          fiscalYear,
        });
        const annualDividendAccumulation = {
          fiscalYear,
          totalTercatat: byRecipient.reduce((s, r) => s + r.tercatatAmount, 0),
          totalCair: byRecipient.reduce((s, r) => s + r.cairAmount, 0),
          byRecipient,
        };

        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: toolResult({
            transactionCount: rows.length,
            filter: { brandId: brandId || "all", startDate: startDate || null, endDate: endDate || null },
            summary,
            feeSplit,
            dividendRecorded,
            dividendPaid,
            totalDiterimaPerOrang,
            annualDividendAccumulation,
          }),
        });
      }

      case "list_transactions": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        const kind = typeof args.kind === "string" ? args.kind.trim() : "";
        const category = typeof args.category === "string" ? args.category.trim() : "";
        const paymentStatus = typeof args.paymentStatus === "string" ? args.paymentStatus.trim() : "";
        const startDate = typeof args.startDate === "string" ? args.startDate.trim() : "";
        const endDate = typeof args.endDate === "string" ? args.endDate.trim() : "";
        const search = typeof args.search === "string" ? args.search.trim().toLowerCase() : "";
        const limit = Math.min(Math.max(Number(args.limit) || 50, 1), 500);

        let q = adminDb
          .from("transactions")
          .select("id, brand_id, kind, txn_date, description, category, amount, payment_method, ref, notes, payment_status, liability_id, brands(name)")
          .order("txn_date", { ascending: false })
          .limit(limit);

        if (brandId) q = q.eq("brand_id", brandId);
        if (kind) q = q.eq("kind", kind);
        if (category) q = q.eq("category", category);
        if (paymentStatus) q = q.eq("payment_status", paymentStatus);
        if (startDate) q = q.gte("txn_date", startDate);
        if (endDate) q = q.lte("txn_date", endDate);

        const { data, error } = await q;
        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });

        let rows = (data ?? []) as unknown as TransactionRow[];
        if (search) {
          rows = rows.filter(
            (r) =>
              r.description?.toLowerCase().includes(search) ||
              r.ref?.toLowerCase().includes(search) ||
              r.notes?.toLowerCase().includes(search) ||
              r.category?.toLowerCase().includes(search)
          );
        }

        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: toolResult({ count: rows.length, transactions: rows }),
        });
      }

      case "create_transaction": {
        const brandId = String(args.brandId || "").trim();
        const kind = String(args.kind || "").trim() as "income" | "expense";
        const txnDate = String(args.txnDate || "").trim();
        const description = String(args.description || "").trim();
        const amount = Number(args.amount);

        if (!brandId || !txnDate || !description || !(amount >= 0)) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: "brandId, kind, txnDate, description, dan amount wajib valid." }, true),
          });
        }

        const { data: closings } = await adminDb
          .from("book_closings")
          .select("*")
          .eq("brand_id", brandId);
        const closed = findClosedPeriodForDate((closings ?? []) as BookClosingRow[], brandId, txnDate);
        if (closed) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult(
              { error: `Periode ${closed.period} sudah tutup buku (${closed.start_date} s.d. ${closed.cutoff_date}).` },
              true
            ),
          });
        }

        const { data: inserted, error } = await adminDb
          .from("transactions")
          .insert({
            brand_id: brandId,
            kind,
            txn_date: txnDate,
            description,
            amount,
            category: typeof args.category === "string" ? args.category : kind === "income" ? "Penjualan" : "Operasional",
            payment_method: typeof args.paymentMethod === "string" ? args.paymentMethod : "Transfer",
            payment_status: typeof args.paymentStatus === "string" ? args.paymentStatus : "sudah_dibayar",
            ref: typeof args.ref === "string" ? args.ref : null,
            notes: typeof args.notes === "string" ? args.notes : null,
          })
          .select()
          .single();

        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ transaction: inserted }) });
      }

      case "update_transaction": {
        const txnId = String(args.id || "").trim();
        if (!txnId) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "id transaksi wajib diisi." }, true) });
        }

        const { data: existing, error: fErr } = await adminDb
          .from("transactions")
          .select("*")
          .eq("id", txnId)
          .single();
        if (fErr || !existing) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "Transaksi tidak ditemukan." }, true) });
        }

        const nextDate = typeof args.txnDate === "string" ? args.txnDate.trim() : existing.txn_date;
        const { data: closings } = await adminDb
          .from("book_closings")
          .select("*")
          .eq("brand_id", existing.brand_id);
        const closedOld = findClosedPeriodForDate((closings ?? []) as BookClosingRow[], existing.brand_id, existing.txn_date);
        const closedNew = findClosedPeriodForDate((closings ?? []) as BookClosingRow[], existing.brand_id, nextDate);
        const closed = closedOld || closedNew;
        if (closed) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult(
              { error: `Periode ${closed.period} sudah tutup buku (${closed.start_date} s.d. ${closed.cutoff_date}).` },
              true
            ),
          });
        }

        const patch: Record<string, unknown> = {};
        if (typeof args.category === "string") patch.category = args.category;
        if (typeof args.description === "string") patch.description = args.description;
        if (typeof args.amount === "number") patch.amount = args.amount;
        if (typeof args.txnDate === "string") patch.txn_date = args.txnDate;
        if (typeof args.paymentMethod === "string") patch.payment_method = args.paymentMethod;
        if (typeof args.paymentStatus === "string") patch.payment_status = args.paymentStatus;
        if (typeof args.notes === "string") patch.notes = args.notes;

        const { data: updated, error: uErr } = await adminDb
          .from("transactions")
          .update(patch)
          .eq("id", txnId)
          .select()
          .single();

        if (uErr) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: uErr.message }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ transaction: updated }) });
      }

      case "list_book_closings": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        let q = adminDb
          .from("book_closings")
          .select("*, brands(name)")
          .order("cutoff_date", { ascending: false });
        if (brandId) q = q.eq("brand_id", brandId);
        const { data, error } = await q;
        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ bookClosings: data ?? [] }) });
      }

      case "create_book_closing": {
        const brandId = String(args.brandId || "").trim();
        const startDate = String(args.startDate || "").trim();
        const cutoffDate = String(args.cutoffDate || "").trim();
        const periodLabel =
          typeof args.periodLabel === "string" && args.periodLabel.trim()
            ? args.periodLabel.trim()
            : `${startDate} – ${cutoffDate}`;

        if (!brandId || !startDate || !cutoffDate || startDate > cutoffDate) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: "brandId, startDate, dan cutoffDate wajib valid (startDate <= cutoffDate)." }, true),
          });
        }

        const [{ data: txns }, { data: splits }] = await Promise.all([
          adminDb
            .from("transactions")
            .select("*")
            .eq("brand_id", brandId)
            .gte("txn_date", startDate)
            .lte("txn_date", cutoffDate)
            .limit(5000),
          adminDb
            .from("fee_splits")
            .select("*")
            .eq("brand_id", brandId)
            .order("effective_from", { ascending: false }),
        ]);

        const sum = summarize((txns ?? []) as TransactionRow[]);
        const split = latestFeeSplitsByBrand((splits ?? []) as FeeSplitRow[])[0];
        const fee = split ? computeFeeSplit(sum.operatingProfit, split) : null;

        const { data: inserted, error } = await adminDb
          .from("book_closings")
          .insert({
            brand_id: brandId,
            period: periodLabel,
            start_date: startDate,
            cutoff_date: cutoffDate,
            income: sum.income,
            expense: sum.expense,
            debt_paid: sum.debtPaid,
            fee_paid: sum.feePaid,
            belum_reimburse: sum.belumReimburse,
            operating_profit: sum.operatingProfit,
            net_cash: sum.net,
            dividend_amount: fee?.dividend ?? 0,
            management_fee_amount: fee?.managementFee ?? 0,
            retained_amount: fee?.retained ?? sum.operatingProfit,
            payroll_total: 0,
            fee_split_snapshot: split && fee
              ? {
                  dividend_pct: split.dividend_pct,
                  management_fee_pct: split.management_fee_pct,
                  retained_pct: split.retained_pct,
                  dividendBreakdown: fee.dividendBreakdown.map((d) => ({ name: d.name, amount: d.amount, pct: d.pct })),
                  feeBreakdown: fee.feeBreakdown.map((m) => ({ name: m.name, amount: m.amount, pct: m.pct })),
                }
              : {},
            notes: typeof args.notes === "string" ? args.notes : "Ditutup via MCP",
            closed_by_name: "MCP Client",
          })
          .select()
          .single();

        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        const { accruals: dividendAccruals } = await recordClosingDividendAccruals(
          adminDb,
          inserted as BookClosingRow,
          split ?? null
        );
        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: toolResult({ bookClosing: inserted, dividendAccruals }),
        });
      }

      case "fetch_external_income":
      case "sync_external_income": {
        const brandId = String(args.brandId || "").trim();
        if (!brandId) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "brandId wajib diisi." }, true) });
        }

        const { data: brand } = await adminDb
          .from("brands")
          .select("id, name, slug")
          .eq("id", brandId)
          .maybeSingle();
        if (!brand) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "Brand tidak ditemukan." }, true) });
        }

        const cfg = await getExternalIncomeServerConfig({
          brandId,
          brandSlug: brand.slug,
          brandName: brand.name,
          supabaseFallback: adminDb,
        });
        if (!cfg.apiUrl || !cfg.apiKey) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: `API Income Eksternal untuk ${brand.name} belum dikonfigurasi.` }, true),
          });
        }

        const url = new URL(cfg.apiUrl);
        if (typeof args.startDate === "string" && args.startDate.trim()) {
          url.searchParams.set("startDate", args.startDate.trim());
        }
        if (typeof args.endDate === "string" && args.endDate.trim()) {
          url.searchParams.set("endDate", args.endDate.trim());
        }
        url.searchParams.set("source", typeof args.source === "string" ? args.source : "all");
        url.searchParams.set("status", typeof args.status === "string" ? args.status : "paid");
        const limit = Math.min(Math.max(Number(args.limit) || 200, 1), 1000);
        url.searchParams.set("limit", String(limit));
        if (args.syncMayar === true) url.searchParams.set("syncMayar", "true");

        const extRes = await fetch(url.toString(), {
          method: "GET",
          headers: { "X-API-Key": cfg.apiKey, Accept: "application/json" },
          cache: "no-store",
        });
        const extJson = (await extRes.json().catch(() => null)) as WhereIsItIncomeResponse | { error?: string } | null;
        if (!extRes.ok || !extJson || !("transactions" in extJson)) {
          const msg =
            extJson && "error" in extJson && extJson.error
              ? extJson.error
              : `Upstream API merespons HTTP ${extRes.status}`;
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: msg }, true) });
        }

        if (toolName === "fetch_external_income") {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult(extJson) });
        }

        // sync_external_income: impor ke tabel transactions dengan deduplikasi & proteksi Tutup Buku
        const amountMode = args.amountMode === "paid" ? "paid" : "net";
        const [{ data: existingTxns }, { data: closings }] = await Promise.all([
          adminDb.from("transactions").select("ref, notes").eq("brand_id", brandId).eq("kind", "income").limit(5000),
          adminDb.from("book_closings").select("*").eq("brand_id", brandId),
        ]);

        const seen = new Set<string>();
        for (const row of (existingTxns ?? []) as { ref: string | null; notes: string | null }[]) {
          if (row.ref) seen.add(`ref:${row.ref}`);
          const m = row.notes?.match(/whereisit_id:([^\s|]+)/);
          if (m?.[1]) seen.add(whereIsItSyncTag(m[1]));
        }

        const toInsert: Record<string, unknown>[] = [];
        let skippedAlreadyImported = 0;
        let skippedClosedPeriod = 0;
        let skippedPending = 0;
        const importedOrders: string[] = [];

        for (const tx of extJson.transactions) {
          if (tx.paymentStatus?.toUpperCase() === "PENDING" || (tx.netAmount <= 0 && tx.paidAmount <= 0)) {
            skippedPending++;
            continue;
          }
          if (seen.has(whereIsItSyncTag(tx.id)) || (tx.orderNumber && seen.has(`ref:${tx.orderNumber}`))) {
            skippedAlreadyImported++;
            continue;
          }
          const txnDate = extractJakartaDate(tx.paidAt || tx.date);
          if (findClosedPeriodForDate((closings ?? []) as BookClosingRow[], brandId, txnDate)) {
            skippedClosedPeriod++;
            continue;
          }

          const amount = Math.max(0, Math.round(amountMode === "paid" ? tx.paidAmount : tx.netAmount));
          const sourceLabel = tx.source === "strava" ? "Strava" : tx.source === "store" ? "Store" : tx.source;
          const customerPart = tx.customerName ? ` (${tx.customerName})` : "";
          toInsert.push({
            brand_id: brandId,
            channel_id: null,
            kind: "income",
            txn_date: txnDate,
            description: `[${brand.name} ${sourceLabel}] ${tx.orderNumber}${customerPart} — ${tx.description}`,
            category: tx.source === "strava" ? "Strava / Event" : "Penjualan",
            amount,
            payment_method: tx.paymentMethod || tx.paymentGateway || "Mayar",
            ref: tx.orderNumber || tx.id,
            notes: [
              whereIsItSyncTag(tx.id),
              `source:${tx.source}`,
              `paid:${tx.paidAmount}`,
              `fee:${tx.gatewayFee}`,
              `net:${tx.netAmount}`,
              tx.channel ? `channel:${tx.channel}` : null,
              tx.paymentStatus ? `status:${tx.paymentStatus}` : null,
            ]
              .filter(Boolean)
              .join(" | "),
            payment_status: "sudah_dibayar",
            reimbursed_at: null,
            liability_id: null,
          });
          importedOrders.push(tx.orderNumber);
        }

        if (toInsert.length > 0) {
          const { error: insErr } = await adminDb.from("transactions").insert(toInsert);
          if (insErr) {
            return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: insErr.message }, true) });
          }
        }

        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: toolResult({
            brand: brand.name,
            totalFetched: extJson.transactions.length,
            importedCount: toInsert.length,
            skippedAlreadyImported,
            skippedClosedPeriod,
            skippedPending,
            importedOrders,
          }),
        });
      }

      case "create_brand": {
        const name = String(args.name || "").trim();
        const slug = String(args.slug || "").trim().toLowerCase();
        if (!name || !slug) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "name dan slug wajib diisi." }, true) });
        }
        const { data, error } = await adminDb
          .from("brands")
          .insert({
            name,
            slug,
            segment: typeof args.segment === "string" ? args.segment : null,
            description: typeof args.description === "string" ? args.description : null,
            is_active: true,
          })
          .select()
          .single();
        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ brand: data }) });
      }

      case "delete_transaction":
      case "reimburse_transaction": {
        const txnId = String(args.id || "").trim();
        if (!txnId) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "id wajib diisi." }, true) });
        }
        const { data: existing, error: fErr } = await adminDb
          .from("transactions")
          .select("*")
          .eq("id", txnId)
          .single();
        if (fErr || !existing) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "Transaksi tidak ditemukan." }, true) });
        }
        const { data: closings } = await adminDb.from("book_closings").select("*").eq("brand_id", existing.brand_id);
        const closed = findClosedPeriodForDate((closings ?? []) as BookClosingRow[], existing.brand_id, existing.txn_date);
        if (closed) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: `Periode ${closed.period} sudah tutup buku (${closed.start_date} s.d. ${closed.cutoff_date}).` }, true),
          });
        }
        if (toolName === "delete_transaction") {
          const { error: dErr } = await adminDb.from("transactions").delete().eq("id", txnId);
          if (dErr) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: dErr.message }, true) });
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ deletedId: txnId }) });
        }
        const { data: updated, error: uErr } = await adminDb
          .from("transactions")
          .update({ payment_status: "sudah_dibayar", reimbursed_at: new Date().toISOString() })
          .eq("id", txnId)
          .select()
          .single();
        if (uErr) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: uErr.message }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ transaction: updated }) });
      }

      case "reopen_book_closing": {
        const closingId = String(args.id || "").trim();
        if (!closingId) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "id closing wajib diisi." }, true) });
        }
        const { error } = await adminDb.from("book_closings").delete().eq("id", closingId);
        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        const deletedAccrualsCount = await deleteUnpaidAccrualsForClosing(adminDb, closingId);
        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: toolResult({ reopenedId: closingId, deletedAccrualsCount }),
        });
      }

      case "set_external_income_config": {
        const brandId = String(args.brandId || "").trim();
        const apiUrl = String(args.apiUrl || "").trim();
        const apiKey = typeof args.apiKey === "string" ? args.apiKey : undefined;
        const { data: brand } = await adminDb.from("brands").select("slug, name").eq("id", brandId).maybeSingle();
        const result = await saveExternalIncomeServerConfig({
          brandId,
          brandSlug: brand?.slug ?? null,
          brandName: brand?.name ?? null,
          apiUrl,
          apiKey,
          supabaseFallback: adminDb,
        });
        if (!result.ok) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: result.error }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult(result.config) });
      }

      case "list_assets": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        let q = adminDb.from("assets").select("*, brands(name)").order("purchased_at", { ascending: false });
        if (brandId) q = q.eq("brand_id", brandId);
        const { data, error } = await q;
        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ assets: data ?? [] }) });
      }

      case "create_asset": {
        const brandId = String(args.brandId || "").trim();
        const name = String(args.name || "").trim();
        const qty = Number(args.qty);
        const unitPrice = Number(args.unitPrice);
        if (!brandId || !name || !(qty > 0) || !(unitPrice >= 0)) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "brandId, name, qty, dan unitPrice wajib valid." }, true) });
        }
        const { data, error } = await adminDb
          .from("assets")
          .insert({
            brand_id: brandId,
            name,
            category: typeof args.category === "string" ? args.category : null,
            qty,
            unit_price: unitPrice,
            total_price: Math.round(qty * unitPrice),
            purchased_at: typeof args.purchasedAt === "string" ? args.purchasedAt : null,
            condition: typeof args.condition === "string" ? args.condition : "Baik",
            notes: typeof args.notes === "string" ? args.notes : null,
          })
          .select()
          .single();
        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ asset: data }) });
      }

      case "list_liabilities": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        let q = adminDb.from("liabilities").select("*, brands(name)").order("creditor");
        if (brandId) q = q.eq("brand_id", brandId);
        const { data, error } = await q;
        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ liabilities: data ?? [] }) });
      }

      case "pay_liability": {
        const liabilityId = String(args.liabilityId || "").trim();
        const amount = Number(args.amount);
        const txnDate = String(args.txnDate || "").trim();
        if (!liabilityId || !(amount > 0) || !txnDate) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "liabilityId, amount, dan txnDate wajib valid." }, true) });
        }
        const { data: liab, error: lErr } = await adminDb.from("liabilities").select("*").eq("id", liabilityId).single();
        if (lErr || !liab) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "Hutang tidak ditemukan." }, true) });
        }
        if (amount > Number(liab.remaining_amount)) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: `Jumlah bayar melebihi sisa hutang (${liab.remaining_amount}).` }, true) });
        }
        const nextRem = Math.max(0, Number(liab.remaining_amount) - amount);
        const { data: txn, error: tErr } = await adminDb
          .from("transactions")
          .insert({
            brand_id: liab.brand_id,
            kind: "expense",
            txn_date: txnDate,
            description: `Bayar hutang: ${liab.creditor}`,
            category: "Pelunasan Hutang",
            amount,
            payment_method: typeof args.paymentMethod === "string" ? args.paymentMethod : "Transfer",
            payment_status: "sudah_dibayar",
            liability_id: liabilityId,
            notes: typeof args.notes === "string" ? args.notes : null,
          })
          .select()
          .single();
        if (tErr) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: tErr.message }, true) });

        await adminDb
          .from("liabilities")
          .update({ remaining_amount: nextRem, status: nextRem === 0 ? "lunas" : "aktif" })
          .eq("id", liabilityId);

        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ transaction: txn, remainingAmount: nextRem }) });
      }

      case "list_employees": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        let q = adminDb.from("employees").select("*, brands(name)").order("name");
        if (brandId) q = q.eq("brand_id", brandId);
        const { data, error } = await q;
        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ employees: data ?? [] }) });
      }

      case "list_payslips": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        const period = typeof args.period === "string" ? args.period.trim() : "";
        const { data, error } = await adminDb
          .from("payslips")
          .select("*, employees(name, role, brand_id), payroll_periods(period, brand_id)")
          .limit(500);
        if (error) return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: error.message }, true) });
        let rows = data ?? [];
        if (brandId) rows = rows.filter((r: Record<string, unknown>) => (r.payroll_periods as { brand_id?: string } | null)?.brand_id === brandId);
        if (period) rows = rows.filter((r: Record<string, unknown>) => (r.payroll_periods as { period?: string } | null)?.period === period);
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ payslips: rows }) });
      }

      case "list_fee_splits_and_dividends": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        let fq = adminDb.from("fee_splits").select("*, brands(name)").order("effective_from", { ascending: false });
        let dq = adminDb.from("dividend_payouts").select("*, brands(name)").order("year", { ascending: false });
        if (brandId) {
          fq = fq.eq("brand_id", brandId);
          dq = dq.eq("brand_id", brandId);
        }
        const [{ data: splits, error: fErr }, { data: dividends, error: dErr }] = await Promise.all([fq, dq]);
        if (fErr || dErr) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: fErr?.message || dErr?.message }, true) });
        }
        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: toolResult({
            feeSplits: latestFeeSplitsByBrand((splits ?? []) as FeeSplitRow[]),
            dividendPayouts: dividends ?? [],
          }),
        });
      }

      case "update_fee_split": {
        const brandId = String(args.brandId || "").trim();
        if (!brandId) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "brandId wajib diisi." }, true) });
        }

        const { data: splitRows, error: fetchErr } = await adminDb
          .from("fee_splits")
          .select("*")
          .eq("brand_id", brandId)
          .order("effective_from", { ascending: false })
          .limit(1);

        if (fetchErr) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: fetchErr.message }, true) });
        }
        const current = (splitRows?.[0] ?? null) as FeeSplitRow | null;
        if (!current) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: `Konfigurasi fee_splits untuk brandId ${brandId} tidak ditemukan.` }, true),
          });
        }

        const patch: Record<string, unknown> = {};

        if (args.managementFeeRecipients !== undefined) {
          if (!Array.isArray(args.managementFeeRecipients) || args.managementFeeRecipients.length === 0) {
            return NextResponse.json({
              jsonrpc: "2.0",
              id,
              result: toolResult({ error: "managementFeeRecipients harus berupa array tidak kosong." }, true),
            });
          }
          let totalFeePct = 0;
          const normalized = [];
          for (const item of args.managementFeeRecipients) {
            if (!item || typeof item !== "object") {
              return NextResponse.json({
                jsonrpc: "2.0",
                id,
                result: toolResult({ error: "Setiap item managementFeeRecipients harus berupa object." }, true),
              });
            }
            const rec = item as Record<string, unknown>;
            const name = typeof rec.name === "string" ? rec.name.trim() : "";
            const pct = Number(rec.pct_of_fee);
            if (!name || !Number.isFinite(pct) || pct < 0) {
              return NextResponse.json({
                jsonrpc: "2.0",
                id,
                result: toolResult({ error: `Item managementFeeRecipients tidak valid: ${JSON.stringify(rec)}` }, true),
              });
            }
            totalFeePct += pct;
            normalized.push({
              name,
              pct_of_fee: pct,
              profile_id: typeof rec.profile_id === "string" && rec.profile_id.trim() ? rec.profile_id.trim() : null,
              employee_id: typeof rec.employee_id === "string" && rec.employee_id.trim() ? rec.employee_id.trim() : null,
            });
          }
          if (Math.abs(totalFeePct - 100) > 1e-6) {
            return NextResponse.json({
              jsonrpc: "2.0",
              id,
              result: toolResult(
                { error: `Total pct_of_fee managementFeeRecipients harus tepat 100 (saat ini: ${totalFeePct}).` },
                true
              ),
            });
          }
          patch.management_fee_recipients = normalized;
        }

        if (args.dividendRecipients !== undefined) {
          if (!Array.isArray(args.dividendRecipients) || args.dividendRecipients.length === 0) {
            return NextResponse.json({
              jsonrpc: "2.0",
              id,
              result: toolResult({ error: "dividendRecipients harus berupa array tidak kosong." }, true),
            });
          }
          let totalDivPct = 0;
          const normalized = [];
          for (const item of args.dividendRecipients) {
            if (!item || typeof item !== "object") {
              return NextResponse.json({
                jsonrpc: "2.0",
                id,
                result: toolResult({ error: "Setiap item dividendRecipients harus berupa object." }, true),
              });
            }
            const rec = item as Record<string, unknown>;
            const name = typeof rec.name === "string" ? rec.name.trim() : "";
            const pct = Number(rec.pct_of_dividend);
            if (!name || !Number.isFinite(pct) || pct < 0) {
              return NextResponse.json({
                jsonrpc: "2.0",
                id,
                result: toolResult({ error: `Item dividendRecipients tidak valid: ${JSON.stringify(rec)}` }, true),
              });
            }
            totalDivPct += pct;
            normalized.push({
              name,
              pct_of_dividend: pct,
              profile_id: typeof rec.profile_id === "string" && rec.profile_id.trim() ? rec.profile_id.trim() : null,
              employee_id: typeof rec.employee_id === "string" && rec.employee_id.trim() ? rec.employee_id.trim() : null,
            });
          }
          if (Math.abs(totalDivPct - 100) > 1e-6) {
            return NextResponse.json({
              jsonrpc: "2.0",
              id,
              result: toolResult(
                { error: `Total pct_of_dividend dividendRecipients harus tepat 100 (saat ini: ${totalDivPct}).` },
                true
              ),
            });
          }
          patch.dividend_recipients = normalized;
        }

        const hasRatioChange =
          args.dividendPct !== undefined ||
          args.managementFeePct !== undefined ||
          args.retainedPct !== undefined;

        if (hasRatioChange) {
          const nextDividendPct = args.dividendPct !== undefined ? Number(args.dividendPct) : Number(current.dividend_pct);
          const nextMgmtFeePct =
            args.managementFeePct !== undefined ? Number(args.managementFeePct) : Number(current.management_fee_pct);
          const nextRetainedPct = args.retainedPct !== undefined ? Number(args.retainedPct) : Number(current.retained_pct);

          if (
            !Number.isFinite(nextDividendPct) ||
            !Number.isFinite(nextMgmtFeePct) ||
            !Number.isFinite(nextRetainedPct) ||
            nextDividendPct < 0 ||
            nextMgmtFeePct < 0 ||
            nextRetainedPct < 0
          ) {
            return NextResponse.json({
              jsonrpc: "2.0",
              id,
              result: toolResult({ error: "dividendPct, managementFeePct, dan retainedPct harus berupa angka >= 0." }, true),
            });
          }
          const sumRatio = nextDividendPct + nextMgmtFeePct + nextRetainedPct;
          if (Math.abs(sumRatio - 100) > 1e-6) {
            return NextResponse.json({
              jsonrpc: "2.0",
              id,
              result: toolResult(
                { error: `dividendPct + managementFeePct + retainedPct harus tepat 100 (saat ini: ${sumRatio}).` },
                true
              ),
            });
          }
          if (args.dividendPct !== undefined) patch.dividend_pct = nextDividendPct;
          if (args.managementFeePct !== undefined) patch.management_fee_pct = nextMgmtFeePct;
          if (args.retainedPct !== undefined) patch.retained_pct = nextRetainedPct;
        }

        if (Object.keys(patch).length === 0) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: "Tidak ada field yang dikirim untuk diubah." }, true),
          });
        }

        const { data: updated, error: updateErr } = await adminDb
          .from("fee_splits")
          .update(patch)
          .eq("id", current.id)
          .select("*, brands(name)")
          .single();

        if (updateErr) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: updateErr.message }, true) });
        }

        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ feeSplit: updated }) });
      }

      case "create_employee": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        const name = typeof args.name === "string" ? args.name.trim() : "";
        if (!brandId) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "brandId wajib diisi." }, true) });
        }
        if (!name) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: "name wajib diisi." }, true) });
        }

        const role = typeof args.role === "string" && args.role.trim() ? args.role.trim() : null;
        const team = typeof args.team === "string" && args.team.trim() ? args.team.trim() : null;
        const monthlySalary = args.monthlySalary !== undefined ? Number(args.monthlySalary) : 0;
        if (!Number.isFinite(monthlySalary) || monthlySalary < 0) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: "monthlySalary harus berupa angka >= 0." }, true),
          });
        }
        const isFixedCost = typeof args.isFixedCost === "boolean" ? args.isFixedCost : false;
        const isManagement = typeof args.isManagement === "boolean" ? args.isManagement : false;
        const isActive = typeof args.isActive === "boolean" ? args.isActive : true;

        const { data: existingRows, error: dupErr } = await adminDb
          .from("employees")
          .select("id, name")
          .eq("brand_id", brandId);
        if (dupErr) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: dupErr.message }, true) });
        }

        const normalizedName = name.toLowerCase();
        const duplicate = (existingRows ?? []).find(
          (row: { id: string; name: string | null }) =>
            String(row.name || "").trim().toLowerCase() === normalizedName
        );
        if (duplicate) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult(
              { error: `Karyawan dengan nama "${name}" sudah terdaftar pada brand ini (id: ${duplicate.id}).` },
              true
            ),
          });
        }

        const { data: created, error: insertErr } = await adminDb
          .from("employees")
          .insert({
            brand_id: brandId,
            name,
            role,
            team,
            monthly_salary: monthlySalary,
            is_fixed_cost: isFixedCost,
            is_management: isManagement,
            is_active: isActive,
          })
          .select("*, brands(name)")
          .single();

        if (insertErr) {
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: insertErr.message }, true) });
        }

        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ employee: created }) });
      }

      case "list_dividend_accruals": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        const fiscalYear =
          args.fiscalYear !== undefined && args.fiscalYear !== null
            ? Number(args.fiscalYear)
            : undefined;
        if (fiscalYear !== undefined && (!Number.isInteger(fiscalYear) || fiscalYear < 2000)) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: "fiscalYear harus berupa tahun buku yang valid." }, true),
          });
        }
        const statusRaw = typeof args.status === "string" ? args.status.trim() : "";
        const status =
          statusRaw === "tercatat" || statusRaw === "cair" ? (statusRaw as DividendAccrualStatus) : undefined;

        const accruals = await listDividendAccruals(adminDb, {
          brandId: brandId || undefined,
          fiscalYear,
          status,
        });
        const accumulationByRecipient = accumulateDividendAccruals(accruals, {
          brandId: brandId || undefined,
          fiscalYear,
        });
        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: toolResult({
            fiscalYear: fiscalYear ?? null,
            accruals,
            accumulationByRecipient,
            summary: {
              totalTercatat: accumulationByRecipient.reduce((s, r) => s + r.tercatatAmount, 0),
              totalCair: accumulationByRecipient.reduce((s, r) => s + r.cairAmount, 0),
            },
          }),
        });
      }

      case "record_dividend_accrual": {
        const bookClosingId = typeof args.bookClosingId === "string" ? args.bookClosingId.trim() : "";
        if (!bookClosingId) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: "bookClosingId wajib diisi." }, true),
          });
        }
        const { data: closing, error: cErr } = await adminDb
          .from("book_closings")
          .select("*")
          .eq("id", bookClosingId)
          .single();
        if (cErr || !closing) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: cErr?.message || "Book closing tidak ditemukan." }, true),
          });
        }
        const { data: splits } = await adminDb
          .from("fee_splits")
          .select("*")
          .eq("brand_id", closing.brand_id)
          .order("effective_from", { ascending: false });
        const latestSplit = latestFeeSplitsByBrand((splits ?? []) as FeeSplitRow[])[0] ?? null;
        const result = await recordClosingDividendAccruals(
          adminDb,
          closing as BookClosingRow,
          latestSplit
        );
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult(result) });
      }

      case "disburse_annual_dividends": {
        const brandId = typeof args.brandId === "string" ? args.brandId.trim() : "";
        const fiscalYear = Number(args.fiscalYear);
        if (!brandId || !Number.isInteger(fiscalYear)) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: "brandId dan fiscalYear wajib diisi." }, true),
          });
        }
        const result = await disburseAnnualDividends(adminDb, {
          brandId,
          fiscalYear,
          disbursementDate: typeof args.disbursementDate === "string" ? args.disbursementDate : undefined,
          paymentMethod: typeof args.paymentMethod === "string" ? args.paymentMethod : undefined,
          notes: typeof args.notes === "string" ? args.notes : undefined,
        });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult(result) });
      }

      case "list_team_invitations": {
        const members = await listTeamInvitationStatus(adminDb);
        return NextResponse.json({
          jsonrpc: "2.0",
          id,
          result: toolResult({
            members,
            summary: {
              total: members.length,
              realEmailCount: members.filter((m) => m.hasRealEmail).length,
              dummyEmailCount: members.filter((m) => m.isDummyEmail).length,
            },
          }),
        });
      }

      case "invite_team_member": {
        const email = typeof args.email === "string" ? args.email.trim() : "";
        const profileId = typeof args.profileId === "string" ? args.profileId.trim() : undefined;
        const employeeId = typeof args.employeeId === "string" ? args.employeeId.trim() : undefined;
        const expiresInDays =
          args.expiresInDays !== undefined ? Number(args.expiresInDays) : 7;
        const originUrl =
          process.env.NEXT_PUBLIC_APP_URL?.trim() ||
          request.nextUrl.origin ||
          "https://vektora-finance.vercel.app";

        const res = await createAndSendInvitation(adminDb, {
          profileId,
          employeeId,
          email,
          originUrl,
          expiresInDays,
        });
        if (!res.ok) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: res.error }, true),
          });
        }
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult(res) });
      }

      case "send_member_slips": {
        const type = args.type === "payslip" ? "payslip" : "management_fee";
        if (type === "payslip") {
          const result = await sendPayslipsByEmail(adminDb, {
            payslipId: typeof args.payslipId === "string" ? args.payslipId : undefined,
            brandId: typeof args.brandId === "string" ? args.brandId : undefined,
            period: typeof args.period === "string" ? args.period : undefined,
            sendAll: args.sendAll === true,
          });
          return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult(result) });
        }

        const result = await sendManagementFeeSlips(adminDb, {
          brandId: typeof args.brandId === "string" ? args.brandId : undefined,
          startDate: typeof args.startDate === "string" ? args.startDate : undefined,
          endDate: typeof args.endDate === "string" ? args.endDate : undefined,
          profileId: typeof args.profileId === "string" ? args.profileId : undefined,
          memberKey: typeof args.memberKey === "string" ? args.memberKey : undefined,
          sendAll: args.sendAll === true,
        });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult(result) });
      }

      case "get_envelope_balances": {
        const brandId = String(args.brandId || args.brand_id || "").trim();
        if (!brandId) {
          return NextResponse.json({
            jsonrpc: "2.0",
            id,
            result: toolResult({ error: "brandId / brand_id wajib diisi." }, true),
          });
        }
        const balances = await getBrandEnvelopeBalances(adminDb, brandId);
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult(balances) });
      }

      case "use_retained_earnings": {
        const brandId = String(args.brandId || args.brand_id || "").trim();
        const amount = Number(args.amount);
        const date = String(args.date || "").trim();
        const reason = String(args.reason || "").trim();
        const result = await recordRetainedEarningsUsage(adminDb, {
          brandId,
          amount,
          date,
          reason,
          createdByName: "MCP Client",
        });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult(result) });
      }

      case "mark_reserve_transferred": {
        const bookClosingId = String(args.bookClosingId || args.book_closing_id || "").trim();
        const result = await markReserveTransferred(adminDb, {
          bookClosingId,
          transferredByName: "MCP Client",
          notes: typeof args.notes === "string" ? args.notes : undefined,
        });
        return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult(result) });
      }

      default:
        return jsonRpcError(id, -32601, `Tool tidak dikenal: ${toolName}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Terjadi kesalahan internal MCP.";
    return NextResponse.json({ jsonrpc: "2.0", id, result: toolResult({ error: message }, true) });
  }
}

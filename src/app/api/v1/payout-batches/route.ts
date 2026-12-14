import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import { dec } from "@/lib/decimal";
import {
  computeFinanceReconciliation,
  generatePayoutBatch,
} from "@/lib/engine/commission-engine";
import { checkKillSwitch } from "@/lib/engine/regulatory-gate";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
  withIdempotency,
} from "@/lib/api-helpers";

/**
 * GET /v1/payout-batches — Lists Finance payout batches or exports CSV (`?format=csv&batch_id=...`)
 */
export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, ["FINANCE_APPROVER", "COMMERCIAL_ADMIN", "AUDITOR", "SYSTEM_ADMIN"]);

    const format = req.nextUrl.searchParams.get("format");
    const batchId = req.nextUrl.searchParams.get("batch_id");

    if (format === "csv" && batchId) {
      requireRoles(actor!, ["FINANCE_APPROVER", "AUDITOR"]);
      const batch = await prisma.payoutBatch.findUnique({
        where: { id: batchId },
        include: {
          items: {
            include: {
              influencer: {
                select: {
                  referralCode: true,
                  publicAlias: true,
                  bankName: true,
                  bankAccountMasked: true,
                  taxCode: true,
                },
              },
            },
          },
        },
      });
      if (!batch) {
        throw new DomainError(404, "BATCH_NOT_FOUND", "Payout Batch Not Found", "Batch not found");
      }

      const header = [
        "batch_code",
        "reconciliation_id",
        "referral_code",
        "payee_alias",
        "tax_code",
        "bank_name",
        "bank_account",
        "currency",
        "gross_amount",
        "pit_withheld_amount",
        "net_payout_amount",
        "bank_reference",
        "status",
      ].join(",");

      const lines = batch.items.map((item) =>
        [
          batch.batchCode,
          batch.reconciliationId,
          item.influencer.referralCode,
          `"${item.influencer.publicAlias.replace(/"/g, '""')}"`,
          actor!.role === "AUDITOR" && item.influencer.taxCode
            ? `***${item.influencer.taxCode.slice(-3)}`
            : item.influencer.taxCode ?? "",
          `"${item.influencer.bankName ?? ""}"`,
          item.bankAccountSnapshot ?? "",
          batch.currency,
          dec(item.grossAmount).toFixed(0),
          dec(item.pitWithheldAmount).toFixed(0),
          dec(item.netPayoutAmount).toFixed(0),
          item.bankReference ?? "",
          item.reconciliationStatus,
        ].join(",")
      );

      return new NextResponse([header, ...lines].join("\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${batch.batchCode}.csv"`,
          "X-Request-Id": requestId,
        },
      });
    }

    const [batches, reconciliation] = await Promise.all([
      prisma.payoutBatch.findMany({
        orderBy: { createdAt: "desc" },
        include: {
          items: {
            include: {
              influencer: { select: { referralCode: true, publicAlias: true } },
            },
          },
        },
      }),
      computeFinanceReconciliation("VND"),
    ]);

    return jsonResponse({ items: batches, reconciliation }, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

const createPayoutSchema = z.object({
  period_start: z.string().datetime().optional(),
  period_end: z.string().datetime().optional(),
  currency: z.string().default("VND"),
  release_all_held_for_close: z.boolean().default(false),
});

/**
 * POST /v1/payout-batches — Normative Finance-Approved Payout Batch Export (FR-014, AT-13)
 */
export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    // Strict RBAC (SRS Section 3): System Admin CANNOT unilaterally approve financial payouts; requires FINANCE_APPROVER + MFA!
    requireRoles(actor!, ["FINANCE_APPROVER"], { requireMfaForPrivileged: true });

    const kill = await checkKillSwitch([{ targetType: "FEATURE", targetKey: "PAYOUTS" }]);
    if (!kill.allowed) {
      throw new DomainError(403, "PAYOUTS_BLOCKED", "Payouts Blocked by Kill-Switch", kill.reason!);
    }

    const body = createPayoutSchema.parse(await req.json().catch(() => ({})));

    return await withIdempotency({
      req,
      endpoint: "POST:/v1/payout-batches",
      actorId: actor!.userId,
      payloadForHash: body,
      requestId,
      execute: async () => {
        const now = new Date();
        const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        const batch = await generatePayoutBatch({
          actorUserId: actor!.userId,
          actorRole: actor!.role,
          periodStart: body.period_start ? new Date(body.period_start) : thirtyDaysAgo,
          periodEnd: body.period_end ? new Date(body.period_end) : now,
          currency: body.currency,
          releaseAllHeldForClose: body.release_all_held_for_close,
          correlationId: requestId,
        });

        const reconciliation = await computeFinanceReconciliation(body.currency);
        return {
          status: 201,
          body: {
            batch,
            reconciliation,
          },
        };
      },
    });
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

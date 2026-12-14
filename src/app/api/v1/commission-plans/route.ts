import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import { dec } from "@/lib/decimal";
import { checkRegulatoryAuthorization } from "@/lib/engine/regulatory-gate";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    await authenticateRequest(req);
    const plans = await prisma.commissionPlan.findMany({
      orderBy: [{ planCode: "asc" }, { version: "desc" }],
      include: { rules: { orderBy: { priority: "desc" } } },
    });
    return jsonResponse({ items: plans }, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

const createPlanVersionSchema = z.object({
  plan_code: z.string().min(3),
  name_vi: z.string().min(3),
  name_en: z.string().min(3),
  operating_mode: z
    .enum(["DIRECT_AFFILIATE", "CROSS_REFERRAL", "REGULATED_MLM"])
    .default("DIRECT_AFFILIATE"),
  attribution_window_days: z.number().int().min(1).max(90).default(30),
  hold_days: z.number().int().min(0).max(90).default(14),
  hard_aggregate_cap_pct: z.union([z.number(), z.string()]).default(25),
  upline_rate_pct: z.union([z.number(), z.string()]).default(0),
  valid_from: z.string().datetime().optional(),
  activate_immediately_with_approvals: z
    .object({
      finance_approver_id: z.string().uuid(),
      legal_approver_id: z.string().uuid(),
    })
    .optional(),
  rules: z
    .array(
      z.object({
        rule_code: z.string().min(2),
        participant_category: z.string().default("ALL"),
        product_skus_csv: z.string().default("*"),
        rate_type: z
          .enum(["PERCENTAGE", "FIXED_PER_UNIT", "FIXED_PER_ORDER"])
          .default("PERCENTAGE"),
        rate_value: z.union([z.number(), z.string()]),
        per_order_cap_vnd: z.union([z.number(), z.string()]).optional().nullable(),
        priority: z.number().int().default(100),
      })
    )
    .min(1),
});

/**
 * POST /v1/commission-plans — Creates a new immutable plan version (AT-10: never mutates old versions)
 */
export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, ["COMMERCIAL_ADMIN", "FINANCE_APPROVER", "LEGAL_APPROVER", "SYSTEM_ADMIN"], {
      requireMfaForPrivileged: true,
    });

    const body = createPlanVersionSchema.parse(await req.json());
    const validFrom = body.valid_from ? new Date(body.valid_from) : new Date();

    // Fail-closed: cannot activate a REGULATED_MLM plan unless Vietnam MLM authorization is active (FR-009)
    if (body.operating_mode === "REGULATED_MLM" && body.activate_immediately_with_approvals) {
      const mlmGate = await checkRegulatoryAuthorization({
        country: "VN",
        scopeType: "OPERATING_MODE",
        scopeKey: "REGULATED_MLM",
        at: validFrom,
      });
      if (!mlmGate.allowed) {
        throw new DomainError(
          403,
          "MLM_AUTHORIZATION_REQUIRED",
          "Regulated MLM Authorization Absent",
          mlmGate.reason ?? "Cannot activate REGULATED_MLM plan before Decree 137/2026 authorization"
        );
      }
    }

    const latest = await prisma.commissionPlan.findFirst({
      where: { planCode: body.plan_code.toUpperCase() },
      orderBy: { version: "desc" },
    });
    const nextVersion = (latest?.version ?? 0) + 1;

    const created = await prisma.$transaction(async (tx) => {
      let approvalState = "DRAFT";
      let financeApproverId: string | null = null;
      let legalApproverId: string | null = null;

      if (body.activate_immediately_with_approvals) {
        const fin = await tx.user.findUnique({
          where: { id: body.activate_immediately_with_approvals.finance_approver_id },
        });
        const leg = await tx.user.findUnique({
          where: { id: body.activate_immediately_with_approvals.legal_approver_id },
        });
        if (
          !fin ||
          fin.role !== "FINANCE_APPROVER" ||
          !leg ||
          leg.role !== "LEGAL_APPROVER" ||
          fin.id === actor!.userId && actor!.role === "COMMERCIAL_ADMIN" ||
          leg.id === actor!.userId && actor!.role === "COMMERCIAL_ADMIN"
        ) {
          throw new DomainError(
            403,
            "APPROVAL_SEGREGATION_VIOLATION",
            "Segregation of Duties Required",
            "Activating a plan requires distinct Finance Approver and Legal Approver roles"
          );
        }

        // Supersede previous ACTIVE plans for VN from validFrom onward without mutating old historical CommissionEntry rows (AT-10)
        await tx.commissionPlan.updateMany({
          where: { country: "VN", approvalState: "ACTIVE" },
          data: { approvalState: "SUPERSEDED", validTo: validFrom },
        });

        approvalState = "ACTIVE";
        financeApproverId = fin.id;
        legalApproverId = leg.id;
      }

      const plan = await tx.commissionPlan.create({
        data: {
          planCode: body.plan_code.toUpperCase(),
          version: nextVersion,
          nameVi: body.name_vi,
          nameEn: body.name_en,
          country: "VN",
          operatingMode: body.operating_mode,
          attributionWindowDays: body.attribution_window_days,
          holdDays: body.hold_days,
          hardAggregateCapPct: dec(body.hard_aggregate_cap_pct),
          uplineRatePct: dec(body.upline_rate_pct),
          approvalState,
          validFrom,
          createdById: actor!.userId,
          financeApproverId,
          legalApproverId,
          rules: {
            create: body.rules.map((r) => ({
              ruleCode: r.rule_code.toUpperCase(),
              version: nextVersion,
              country: "VN",
              participantCategory: r.participant_category,
              productSkusCsv: r.product_skus_csv,
              rateType: r.rate_type,
              rateValue: dec(r.rate_value),
              perOrderCapVnd:
                r.per_order_cap_vnd !== undefined && r.per_order_cap_vnd !== null
                  ? dec(r.per_order_cap_vnd)
                  : null,
              priority: r.priority,
              validFrom,
              approvalState: "APPROVED",
            })),
          },
        },
        include: { rules: true },
      });

      await appendAuditEvent(
        {
          actorId: actor!.userId,
          actorRole: actor!.role,
          action: "COMMISSION_PLAN_VERSION_CREATED",
          entityType: "CommissionPlan",
          entityId: plan.id,
          correlationId: requestId,
          after: {
            planCode: plan.planCode,
            version: plan.version,
            approvalState: plan.approvalState,
          },
        },
        tx
      );

      return plan;
    });

    return jsonResponse(created, requestId, 201);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

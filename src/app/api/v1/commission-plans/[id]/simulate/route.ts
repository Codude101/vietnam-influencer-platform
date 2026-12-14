import { NextRequest } from "next/server";
import { ensureDbPragmas, prisma } from "@/lib/db";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import { normalizeOrderWebhook } from "@/lib/engine/webhook-adapters";
import { evaluateOrderCommission } from "@/lib/engine/commission-engine";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

/**
 * POST /v1/commission-plans/{id}/simulate — Normative simulation endpoint (SRS Section 7)
 * Previews payouts, cross-referral splits, campaign stacking, caps, and compliance failures
 * without writing orders or ledger entries.
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, [
      "COMMERCIAL_ADMIN",
      "FINANCE_APPROVER",
      "LEGAL_APPROVER",
      "SYSTEM_ADMIN",
      "AUDITOR",
    ]);

    const { id } = await context.params;
    const plan = await prisma.commissionPlan.findUnique({ where: { id } });
    if (!plan) {
      throw new DomainError(
        404,
        "PLAN_NOT_FOUND",
        "Commission Plan Not Found",
        `Commission plan ${id} does not exist`
      );
    }

    const rawBody = (await req.json()) as Record<string, unknown>;
    const normalized = normalizeOrderWebhook({
      idempotency_key: `sim_${requestId}`,
      external_order_id: `SIM-${Date.now()}`,
      ...rawBody,
    });

    const { evaluation } = await evaluateOrderCommission({
      event: normalized,
      explicitPlanId: plan.id,
      requestUplineEvaluation: Boolean(rawBody.request_upline_evaluation),
    });

    return jsonResponse(
      {
        simulation: true,
        plan_id: plan.id,
        ...evaluation,
      },
      requestId
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

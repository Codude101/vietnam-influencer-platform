import { NextRequest } from "next/server";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import { canonicalHash } from "@/lib/crypto";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

/**
 * POST /v1/campaigns/{id}/submit — Normative campaign workflow submission (FR-012)
 * Transitions DRAFT -> SUBMITTED for Finance review.
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, ["COMMERCIAL_ADMIN", "SYSTEM_ADMIN"], {
      requireMfaForPrivileged: true,
    });

    const { id } = await context.params;
    const campaign = await prisma.campaign.findUnique({ where: { id } });
    if (!campaign) {
      throw new DomainError(404, "CAMPAIGN_NOT_FOUND", "Campaign Not Found", "Campaign does not exist");
    }
    if (campaign.approvalState !== "DRAFT") {
      throw new DomainError(
        409,
        "INVALID_CAMPAIGN_STATE",
        "Invalid Campaign State",
        `Only DRAFT campaigns can be submitted (current state: ${campaign.approvalState})`
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.campaign.update({
        where: { id: campaign.id },
        data: { approvalState: "SUBMITTED" },
      });

      await tx.approvalRecord.create({
        data: {
          entityType: "CAMPAIGN",
          entityId: campaign.id,
          stage: "SUBMIT",
          actorId: actor!.userId,
          actorRole: actor!.role,
          decision: "SUBMITTED",
          beforeHash: canonicalHash(campaign),
          afterHash: canonicalHash(next),
        },
      });

      await appendAuditEvent(
        {
          actorId: actor!.userId,
          actorRole: actor!.role,
          action: "CAMPAIGN_SUBMITTED",
          entityType: "Campaign",
          entityId: campaign.id,
          correlationId: requestId,
          before: campaign,
          after: next,
        },
        tx
      );

      return next;
    });

    return jsonResponse(updated, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

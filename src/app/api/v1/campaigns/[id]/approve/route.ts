import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { appendAuditEvent, recordOutboxEvent } from "@/lib/audit";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import { canonicalHash } from "@/lib/crypto";
import { checkRegulatoryAuthorization } from "@/lib/engine/regulatory-gate";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

const approveSchema = z.object({
  decision: z.enum(["APPROVE", "REJECT", "PAUSE"]).default("APPROVE"),
  reason: z.string().optional(),
  evidence_uri: z.string().optional(),
});

/**
 * POST /v1/campaigns/{id}/approve — Normative role-gated campaign approval (FR-012, AT-14)
 * Enforces strict sequence & segregation of duties:
 *   Commercial draft -> SUBMITTED -> FINANCE_APPROVER (FINANCE_APPROVED) -> LEGAL_APPROVER (ACTIVE)
 *   Campaign author CANNOT self-approve at any gate!
 */
export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, ["FINANCE_APPROVER", "LEGAL_APPROVER"], {
      requireMfaForPrivileged: true,
    });

    const { id } = await context.params;
    const body = approveSchema.parse(await req.json().catch(() => ({})));

    const campaign = await prisma.campaign.findUnique({ where: { id } });
    if (!campaign) {
      throw new DomainError(404, "CAMPAIGN_NOT_FOUND", "Campaign Not Found", "Campaign does not exist");
    }

    // Segregation of duties (SRS Section 3, FR-012, AT-14): campaign author cannot self-approve!
    if (campaign.createdById === actor!.userId) {
      throw new DomainError(
        403,
        "SELF_APPROVAL_PROHIBITED",
        "Segregation of Duties Violation",
        "Campaign author cannot approve their own campaign"
      );
    }

    if (body.decision === "PAUSE") {
      const paused = await prisma.campaign.update({
        where: { id: campaign.id },
        data: { approvalState: "PAUSED" },
      });
      await appendAuditEvent({
        actorId: actor!.userId,
        actorRole: actor!.role,
        action: "CAMPAIGN_PAUSED",
        entityType: "Campaign",
        entityId: campaign.id,
        correlationId: requestId,
        before: campaign,
        after: paused,
        reason: body.reason ?? null,
      });
      return jsonResponse(paused, requestId);
    }

    if (body.decision === "REJECT") {
      const rejected = await prisma.$transaction(async (tx) => {
        const next = await tx.campaign.update({
          where: { id: campaign.id },
          data: { approvalState: "REJECTED" },
        });
        await tx.approvalRecord.create({
          data: {
            entityType: "CAMPAIGN",
            entityId: campaign.id,
            stage: "REJECT",
            actorId: actor!.userId,
            actorRole: actor!.role,
            decision: "REJECTED",
            reason: body.reason ?? null,
            beforeHash: canonicalHash(campaign),
            afterHash: canonicalHash(next),
          },
        });
        await appendAuditEvent(
          {
            actorId: actor!.userId,
            actorRole: actor!.role,
            action: "CAMPAIGN_REJECTED",
            entityType: "Campaign",
            entityId: campaign.id,
            correlationId: requestId,
            before: campaign,
            after: next,
            reason: body.reason ?? null,
          },
          tx
        );
        return next;
      });
      return jsonResponse(rejected, requestId);
    }

    // Stage 1: Finance Approval (SUBMITTED -> FINANCE_APPROVED)
    if (campaign.approvalState === "SUBMITTED") {
      if (actor!.role !== "FINANCE_APPROVER") {
        throw new DomainError(
          403,
          "FINANCE_APPROVAL_REQUIRED_FIRST",
          "Finance Approval Required",
          "SUBMITTED campaigns must be approved by a FINANCE_APPROVER before Legal/Regulatory activation"
        );
      }

      const finApproved = await prisma.$transaction(async (tx) => {
        const next = await tx.campaign.update({
          where: { id: campaign.id },
          data: {
            approvalState: "FINANCE_APPROVED",
            financeApproverId: actor!.userId,
            financeApprovedAt: new Date(),
          },
        });
        await tx.approvalRecord.create({
          data: {
            entityType: "CAMPAIGN",
            entityId: campaign.id,
            stage: "FINANCE_APPROVAL",
            actorId: actor!.userId,
            actorRole: actor!.role,
            decision: "APPROVED",
            reason: body.reason ?? null,
            evidenceUri: body.evidence_uri ?? null,
            beforeHash: canonicalHash(campaign),
            afterHash: canonicalHash(next),
          },
        });
        await appendAuditEvent(
          {
            actorId: actor!.userId,
            actorRole: actor!.role,
            action: "CAMPAIGN_FINANCE_APPROVED",
            entityType: "Campaign",
            entityId: campaign.id,
            correlationId: requestId,
            before: campaign,
            after: next,
            reason: body.reason ?? null,
          },
          tx
        );
        return next;
      });

      return jsonResponse(finApproved, requestId);
    }

    // Stage 2: Legal / Regulatory Final Activation (FINANCE_APPROVED -> ACTIVE)
    if (campaign.approvalState === "FINANCE_APPROVED") {
      if (actor!.role !== "LEGAL_APPROVER") {
        throw new DomainError(
          403,
          "LEGAL_APPROVAL_REQUIRED",
          "Legal/Regulatory Approval Required",
          "FINANCE_APPROVED campaigns require a LEGAL_APPROVER to activate"
        );
      }
      if (campaign.financeApproverId === actor!.userId) {
        throw new DomainError(
          403,
          "DUAL_ROLE_SEGREGATION",
          "Segregation of Duties Violation",
          "Legal approver must be a distinct user from the Finance approver"
        );
      }

      // Fail-closed check: Country & DIRECT_AFFILIATE regulatory authorizations must be valid (AT-15)
      const authGate = await checkRegulatoryAuthorization({
        country: campaign.country,
        scopeType: "OPERATING_MODE",
        scopeKey: "DIRECT_AFFILIATE",
        at: new Date(),
      });
      if (!authGate.allowed) {
        throw new DomainError(
          403,
          "REGULATORY_GATE_CLOSED",
          "Regulatory Authorization Gate Closed",
          authGate.reason ?? "Cannot activate campaign while regulatory authorization is inactive/expired"
        );
      }

      const activated = await prisma.$transaction(async (tx) => {
        const next = await tx.campaign.update({
          where: { id: campaign.id },
          data: {
            approvalState: "ACTIVE",
            legalApproverId: actor!.userId,
            legalApprovedAt: new Date(),
            approverEvidenceUri: body.evidence_uri ?? campaign.approverEvidenceUri,
          },
        });
        await tx.approvalRecord.create({
          data: {
            entityType: "CAMPAIGN",
            entityId: campaign.id,
            stage: "LEGAL_APPROVAL",
            actorId: actor!.userId,
            actorRole: actor!.role,
            decision: "APPROVED",
            reason: body.reason ?? null,
            evidenceUri: body.evidence_uri ?? null,
            beforeHash: canonicalHash(campaign),
            afterHash: canonicalHash(next),
          },
        });
        await recordOutboxEvent(
          {
            eventType: "campaign.activated",
            aggregateType: "Campaign",
            aggregateId: campaign.id,
            correlationId: requestId,
            payload: {
              campaignId: campaign.id,
              campaignCode: campaign.campaignCode,
              version: campaign.version,
            },
          },
          tx
        );
        await appendAuditEvent(
          {
            actorId: actor!.userId,
            actorRole: actor!.role,
            action: "CAMPAIGN_ACTIVATED",
            entityType: "Campaign",
            entityId: campaign.id,
            correlationId: requestId,
            before: campaign,
            after: next,
            reason: body.reason ?? null,
          },
          tx
        );
        return next;
      });

      return jsonResponse(activated, requestId);
    }

    throw new DomainError(
      409,
      "INVALID_APPROVAL_TRANSITION",
      "Invalid Campaign State for Approval",
      `Campaign in state ${campaign.approvalState} cannot be approved directly (must follow DRAFT -> SUBMITTED -> FINANCE_APPROVED -> ACTIVE)`
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { sha256Hex } from "@/lib/crypto";
import { appendAuditEvent, verifyAuditChain } from "@/lib/audit";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

/**
 * GET /v1/compliance/exceptions — Normative Compliance Queue & Regulatory Posture Dashboard
 * (FR-018, Section 2, Section 7, AT-05, AT-06, AT-07, AT-15)
 */
export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, [
      "LEGAL_APPROVER",
      "COMMERCIAL_ADMIN",
      "FINANCE_APPROVER",
      "SYSTEM_ADMIN",
      "AUDITOR",
      "SUPPORT",
    ]);

    const statusFilter = req.nextUrl.searchParams.get("status") || undefined;
    const thirtyDaysAhead = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    const [
      exceptions,
      authorizations,
      killSwitches,
      products,
      expiringCredentials,
      pendingCampaigns,
      pendingReferrals,
      untrainedCount,
      auditVerification,
    ] = await Promise.all([
      prisma.complianceException.findMany({
        where: statusFilter ? { status: statusFilter } : {},
        orderBy: { createdAt: "desc" },
        take: 100,
        include: {
          influencer: { select: { referralCode: true, publicAlias: true, category: true } },
        },
      }),
      prisma.regulatoryAuthorization.findMany({
        orderBy: [{ scopeType: "asc" }, { scopeKey: "asc" }],
      }),
      prisma.runtimeKillSwitch.findMany({
        orderBy: [{ targetType: "asc" }, { targetKey: "asc" }],
      }),
      prisma.product.findMany({
        orderBy: { sku: "asc" },
        include: { claims: true },
      }),
      prisma.professionalCredential.findMany({
        where: {
          OR: [
            { verificationStatus: { in: ["PENDING", "EXPIRED"] } },
            { expiresAt: { lte: thirtyDaysAhead } },
          ],
        },
        include: {
          influencer: { select: { referralCode: true, publicAlias: true, category: true } },
        },
      }),
      prisma.campaign.findMany({
        where: { approvalState: { in: ["SUBMITTED", "FINANCE_APPROVED"] } },
        orderBy: { updatedAt: "desc" },
      }),
      prisma.referralEdge.findMany({
        where: { status: "PENDING_DUAL_APPROVAL" },
        include: {
          parentInfluencer: { select: { referralCode: true } },
          childInfluencer: { select: { referralCode: true } },
        },
      }),
      prisma.influencer.count({
        where: { eligibilityStatus: "ELIGIBLE", trainingCompleted: false },
      }),
      verifyAuditChain(),
    ]);

    const mlmAuth = authorizations.find(
      (a) => a.scopeType === "OPERATING_MODE" && a.scopeKey === "REGULATED_MLM"
    );

    return jsonResponse(
      {
        refreshed_at: new Date().toISOString(),
        mlm_gate_status: {
          operating_mode: "REGULATED_MLM",
          is_active:
            mlmAuth?.authorizationStatus === "APPROVED" &&
            (!mlmAuth.effectiveTo || mlmAuth.effectiveTo > new Date()) &&
            !killSwitches.some(
              (k) => k.targetKey === "REGULATED_MLM" && k.isBlocked
            ),
          authorization: mlmAuth ?? null,
        },
        authorizations,
        kill_switches: killSwitches,
        products_and_claims: products,
        expiring_or_pending_credentials: expiringCredentials,
        approval_queues: {
          campaigns: pendingCampaigns,
          referral_changes: pendingReferrals,
        },
        untrained_eligible_influencers: untrainedCount,
        audit_chain_integrity: auditVerification,
        exceptions,
      },
      requestId
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

const complianceActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("TOGGLE_KILL_SWITCH"),
    target_type: z.enum(["FEATURE", "OPERATING_MODE", "SKU", "CATEGORY", "GEOGRAPHY"]),
    target_key: z.string().min(2),
    is_blocked: z.boolean(),
    reason: z.string().min(3),
  }),
  z.object({
    action: z.literal("UPDATE_AUTHORIZATION"),
    country: z.string().default("VN"),
    scope_type: z.enum(["OPERATING_MODE", "COUNTRY", "PARTICIPANT_CATEGORY", "SKU"]),
    scope_key: z.string().min(2),
    authorization_status: z.enum(["APPROVED", "PENDING", "EXPIRED", "SUSPENDED", "REVOKED"]),
    reference_number: z.string().min(3),
    decree_reference: z.string().default("Decree 137/2026/ND-CP"),
    effective_from: z.string().datetime().optional(),
    effective_to: z.string().datetime().nullable().optional(),
    evidence_uri: z.string().default("https://vault.vn-nutrition.internal/legal/evidence.pdf"),
    notes: z.string().optional(),
  }),
  z.object({
    action: z.literal("RESOLVE_EXCEPTION"),
    exception_id: z.string().uuid(),
    resolution: z.string().min(3),
    status: z.enum(["RESOLVED", "DISMISSED"]).default("RESOLVED"),
  }),
]);

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, ["LEGAL_APPROVER", "SYSTEM_ADMIN"], {
      requireMfaForPrivileged: true,
    });

    const body = complianceActionSchema.parse(await req.json());

    if (body.action === "TOGGLE_KILL_SWITCH") {
      const ks = await prisma.runtimeKillSwitch.upsert({
        where: {
          targetType_targetKey: {
            targetType: body.target_type,
            targetKey: body.target_key.toUpperCase(),
          },
        },
        update: {
          isBlocked: body.is_blocked,
          reason: body.reason,
          updatedById: actor!.userId,
        },
        create: {
          targetType: body.target_type,
          targetKey: body.target_key.toUpperCase(),
          isBlocked: body.is_blocked,
          reason: body.reason,
          updatedById: actor!.userId,
        },
      });

      await appendAuditEvent({
        actorId: actor!.userId,
        actorRole: actor!.role,
        action: body.is_blocked ? "KILL_SWITCH_ENGAGED" : "KILL_SWITCH_RELEASED",
        entityType: "RuntimeKillSwitch",
        entityId: ks.id,
        correlationId: requestId,
        after: ks,
        reason: body.reason,
      });

      return jsonResponse(ks, requestId);
    }

    if (body.action === "UPDATE_AUTHORIZATION") {
      if (actor!.role !== "LEGAL_APPROVER") {
        throw new DomainError(
          403,
          "LEGAL_ROLE_REQUIRED",
          "Legal Approver Required",
          "Only LEGAL_APPROVER can modify statutory regulatory authorizations"
        );
      }

      const authRecord = await prisma.regulatoryAuthorization.upsert({
        where: {
          country_scopeType_scopeKey: {
            country: body.country,
            scopeType: body.scope_type,
            scopeKey: body.scope_key.toUpperCase(),
          },
        },
        update: {
          authorizationStatus: body.authorization_status,
          referenceNumber: body.reference_number,
          decreeReference: body.decree_reference,
          ...(body.effective_from ? { effectiveFrom: new Date(body.effective_from) } : {}),
          ...(body.effective_to !== undefined
            ? { effectiveTo: body.effective_to ? new Date(body.effective_to) : null }
            : {}),
          approvingOfficerId: actor!.userId,
          approvingOfficerName: actor!.email,
          evidenceUri: body.evidence_uri,
          evidenceChecksum: sha256Hex(`${body.reference_number}:${body.evidence_uri}`),
          notes: body.notes ?? null,
        },
        create: {
          country: body.country,
          scopeType: body.scope_type,
          scopeKey: body.scope_key.toUpperCase(),
          authorizationStatus: body.authorization_status,
          referenceNumber: body.reference_number,
          decreeReference: body.decree_reference,
          effectiveFrom: body.effective_from ? new Date(body.effective_from) : new Date(),
          effectiveTo: body.effective_to ? new Date(body.effective_to) : null,
          approvingOfficerId: actor!.userId,
          approvingOfficerName: actor!.email,
          evidenceUri: body.evidence_uri,
          evidenceChecksum: sha256Hex(`${body.reference_number}:${body.evidence_uri}`),
          notes: body.notes ?? null,
        },
      });

      await appendAuditEvent({
        actorId: actor!.userId,
        actorRole: actor!.role,
        action: "REGULATORY_AUTHORIZATION_UPDATED",
        entityType: "RegulatoryAuthorization",
        entityId: authRecord.id,
        correlationId: requestId,
        after: authRecord,
        evidenceUri: authRecord.evidenceUri,
        reason: body.notes ?? null,
      });

      return jsonResponse(authRecord, requestId);
    }

    const resolved = await prisma.complianceException.update({
      where: { id: body.exception_id },
      data: {
        status: body.status,
        resolution: body.resolution,
        resolvedById: actor!.userId,
        resolvedAt: new Date(),
      },
    });

    await appendAuditEvent({
      actorId: actor!.userId,
      actorRole: actor!.role,
      action: "COMPLIANCE_EXCEPTION_RESOLVED",
      entityType: "ComplianceException",
      entityId: resolved.id,
      correlationId: requestId,
      after: resolved,
      reason: body.resolution,
    });

    return jsonResponse(resolved, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

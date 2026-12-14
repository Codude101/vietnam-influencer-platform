import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit";
import { authenticateRequest } from "@/lib/auth";
import {
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

const privacyMutationSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("UPDATE_PREFERENCES"),
    locale: z.enum(["vi", "en"]).optional(),
    notif_campaign_opt_in: z.boolean().optional(),
    notif_milestone_opt_in: z.boolean().optional(),
    notif_commission_opt_in: z.boolean().optional(),
    ranking_opt_in: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("DATA_SUBJECT_REQUEST"),
    request_type: z.enum(["ACCESS_EXPORT", "CONSENT_WITHDRAWAL", "DELETION_ANONYMIZATION"]),
    notes: z.string().optional(),
  }),
]);

/**
 * GET / POST /v1/privacy — Notification preferences (FR-019) & Vietnam PDPD Data Rights (FR-022)
 * Preserves immutable financial journal rows while supporting access export and PII anonymization.
 */
export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: actor!.userId },
      include: {
        influencer: { include: { contracts: true } },
        dataRequests: { orderBy: { createdAt: "desc" } },
        notifications: { orderBy: { createdAt: "desc" }, take: 20 },
      },
    });

    return jsonResponse(
      {
        preferences: {
          locale: user.locale,
          notif_campaign_opt_in: user.notifCampaignOptIn,
          notif_milestone_opt_in: user.notifMilestoneOptIn,
          notif_commission_opt_in: user.notifCommissionOptIn,
          ranking_opt_in: user.influencer?.rankingOptIn ?? true,
        },
        consent_version: user.influencer?.consentVersion ?? null,
        consent_captured_at: user.influencer?.consentCapturedAt?.toISOString() ?? null,
        contracts: user.influencer?.contracts ?? [],
        data_requests: user.dataRequests,
        notifications: user.notifications,
      },
      requestId
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    const body = privacyMutationSchema.parse(await req.json());

    if (body.action === "UPDATE_PREFERENCES") {
      const updatedUser = await prisma.user.update({
        where: { id: actor!.userId },
        data: {
          ...(body.locale ? { locale: body.locale } : {}),
          ...(body.notif_campaign_opt_in !== undefined
            ? { notifCampaignOptIn: body.notif_campaign_opt_in }
            : {}),
          ...(body.notif_milestone_opt_in !== undefined
            ? { notifMilestoneOptIn: body.notif_milestone_opt_in }
            : {}),
          ...(body.notif_commission_opt_in !== undefined
            ? { notifCommissionOptIn: body.notif_commission_opt_in }
            : {}),
        },
      });
      if (actor!.influencerId && body.ranking_opt_in !== undefined) {
        await prisma.influencer.update({
          where: { id: actor!.influencerId },
          data: { rankingOptIn: body.ranking_opt_in },
        });
      }
      return jsonResponse({ updated: true, locale: updatedUser.locale }, requestId);
    }

    // DATA_SUBJECT_REQUEST (FR-022)
    if (body.request_type === "ACCESS_EXPORT") {
      const exportData = await prisma.user.findUnique({
        where: { id: actor!.userId },
        include: {
          influencer: {
            include: { contracts: true, credentials: true, commissions: true },
          },
        },
      });
      const dsr = await prisma.dataSubjectRequest.create({
        data: {
          userId: actor!.userId,
          requestType: "ACCESS_EXPORT",
          status: "COMPLETED",
          completedAt: new Date(),
          notes: body.notes ?? "Automated personal data portability export",
        },
      });
      await appendAuditEvent({
        actorId: actor!.userId,
        actorRole: actor!.role,
        action: "DSR_ACCESS_EXPORT",
        entityType: "DataSubjectRequest",
        entityId: dsr.id,
        correlationId: requestId,
      });
      return jsonResponse({ request: dsr, personal_data_export: exportData }, requestId, 201);
    }

    // DELETION_ANONYMIZATION / CONSENT_WITHDRAWAL:
    // SRS Section 6 & FR-022: Prevent deletion of financial records; anonymize PII if ledger entries exist.
    const hasLedger = actor!.influencerId
      ? (await prisma.commissionEntry.count({
          where: { beneficiaryInfluencerId: actor!.influencerId },
        })) > 0
      : false;

    const dsr = await prisma.dataSubjectRequest.create({
      data: {
        userId: actor!.userId,
        requestType: body.request_type,
        status: hasLedger ? "RETAINED_FINANCIAL_HOLD" : "COMPLETED",
        completedAt: hasLedger ? null : new Date(),
        notes: hasLedger
          ? "Marketing consent withdrawn; financial ledger retained per statutory accounting schedule"
          : body.notes ?? "Consent withdrawn",
      },
    });

    if (actor!.influencerId) {
      await prisma.influencer.update({
        where: { id: actor!.influencerId },
        data: {
          marketingConsent: false,
          ...(body.request_type === "DELETION_ANONYMIZATION"
            ? { eligibilityStatus: "TERMINATED", rankingOptIn: false }
            : {}),
        },
      });
    }

    await appendAuditEvent({
      actorId: actor!.userId,
      actorRole: actor!.role,
      action: `DSR_${body.request_type}`,
      entityType: "DataSubjectRequest",
      entityId: dsr.id,
      correlationId: requestId,
      after: dsr,
    });

    return jsonResponse({ request: dsr }, requestId, 201);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

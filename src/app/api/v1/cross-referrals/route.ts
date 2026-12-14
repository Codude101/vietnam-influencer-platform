import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit";
import { authenticateRequest } from "@/lib/auth";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";
import { validateCrossReferralShares } from "@/lib/engine/referral-graph";

const createCollabSchema = z.object({
  seller_influencer_id: z.string().uuid().optional(),
  partner_referral_code: z.string().min(2).optional(),
  partner_influencer_id: z.string().uuid().optional(),
  seller_share_pct: z.union([z.number(), z.string()]).default(70),
  partner_share_pct: z.union([z.number(), z.string()]).default(30),
  expires_in_days: z.number().int().min(1).max(365).default(60),
  auto_accept: z.boolean().optional().default(false),
});

const acceptSchema = z.object({
  collab_id: z.string().uuid(),
});

export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    const where =
      actor!.role === "INFLUENCER" && actor!.influencerId
        ? {
            OR: [
              { sellerInfluencerId: actor!.influencerId },
              { partnerInfluencerId: actor!.influencerId },
            ],
          }
        : {};

    const collabs = await prisma.crossReferralCollaboration.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        sellerInfluencer: { select: { id: true, referralCode: true, publicAlias: true } },
        partnerInfluencer: { select: { id: true, referralCode: true, publicAlias: true } },
      },
    });
    return jsonResponse({ items: collabs }, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    const raw = await req.json();

    // Partner acceptance flow
    if (raw.collab_id) {
      const { collab_id } = acceptSchema.parse(raw);
      const existing = await prisma.crossReferralCollaboration.findUnique({
        where: { id: collab_id },
      });
      if (!existing) {
        throw new DomainError(404, "COLLAB_NOT_FOUND", "Collaboration Not Found", "Cross-referral collaboration does not exist");
      }
      if (
        actor!.role === "INFLUENCER" &&
        actor!.influencerId !== existing.partnerInfluencerId
      ) {
        throw new DomainError(
          403,
          "PARTNER_ACCEPTANCE_REQUIRED",
          "Only Partner Can Accept",
          "Only the invited partner influencer (or compliance admin) can accept this collaboration"
        );
      }

      const updated = await prisma.crossReferralCollaboration.update({
        where: { id: collab_id },
        data: { status: "ACTIVE", approvedById: actor!.userId },
      });
      await appendAuditEvent({
        actorId: actor!.userId,
        actorRole: actor!.role,
        action: "CROSS_REFERRAL_ACCEPTED",
        entityType: "CrossReferralCollaboration",
        entityId: updated.id,
        correlationId: requestId,
        after: updated,
      });
      return jsonResponse(updated, requestId);
    }

    const body = createCollabSchema.parse(raw);
    const sellerId = body.seller_influencer_id ?? actor!.influencerId;
    if (!sellerId) {
      throw new DomainError(422, "SELLER_REQUIRED", "Seller Influencer Required", "Specify seller_influencer_id");
    }

    const partner = body.partner_influencer_id
      ? await prisma.influencer.findUnique({ where: { id: body.partner_influencer_id } })
      : body.partner_referral_code
        ? await prisma.influencer.findUnique({
            where: { referralCode: body.partner_referral_code.toUpperCase() },
          })
        : null;

    if (!partner) {
      throw new DomainError(404, "PARTNER_NOT_FOUND", "Partner Influencer Not Found", "Partner referral code or ID not found");
    }

    const { sellerSharePct, partnerSharePct } = validateCrossReferralShares(
      sellerId,
      partner.id,
      body.seller_share_pct,
      body.partner_share_pct
    );

    const collabCode = `XREF-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const canAutoActivate =
      body.auto_accept &&
      ["COMMERCIAL_ADMIN", "LEGAL_APPROVER", "SYSTEM_ADMIN"].includes(actor!.role);

    const created = await prisma.crossReferralCollaboration.create({
      data: {
        collabCode,
        sellerInfluencerId: sellerId,
        partnerInfluencerId: partner.id,
        sellerSharePct,
        partnerSharePct,
        status: canAutoActivate ? "ACTIVE" : "PENDING_PARTNER",
        expiresAt: new Date(Date.now() + body.expires_in_days * 24 * 60 * 60 * 1000),
        approvedById: canAutoActivate ? actor!.userId : null,
      },
      include: {
        sellerInfluencer: { select: { referralCode: true, publicAlias: true } },
        partnerInfluencer: { select: { referralCode: true, publicAlias: true } },
      },
    });

    await appendAuditEvent({
      actorId: actor!.userId,
      actorRole: actor!.role,
      action: "CROSS_REFERRAL_CREATED",
      entityType: "CrossReferralCollaboration",
      entityId: created.id,
      correlationId: requestId,
      after: created,
    });

    return jsonResponse(created, requestId, 201);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

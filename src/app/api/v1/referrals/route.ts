import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
  withIdempotency,
} from "@/lib/api-helpers";
import {
  approveReferralChange,
  createOrProposeReferralEdge,
} from "@/lib/engine/referral-graph";

const referralPostSchema = z.object({
  parent_influencer_id: z.string().uuid().optional(),
  parent_referral_code: z.string().optional(),
  child_influencer_id: z.string().uuid().optional(),
  child_referral_code: z.string().optional(),
  effective_from: z.string().datetime().optional(),
  reason: z.string().optional(),
  approve_pending_edge_id: z.string().uuid().optional(),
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
              { parentInfluencerId: actor!.influencerId },
              { childInfluencerId: actor!.influencerId },
            ],
          }
        : {};

    const edges = await prisma.referralEdge.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        parentInfluencer: { select: { id: true, referralCode: true, publicAlias: true } },
        childInfluencer: { select: { id: true, referralCode: true, publicAlias: true } },
      },
    });
    return jsonResponse({ items: edges }, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

/**
 * POST /v1/referrals — Validated referral graph edge creation & dual-approval change (FR-004, AT-02)
 */
export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    const body = referralPostSchema.parse(await req.json());

    if (body.approve_pending_edge_id) {
      requireRoles(actor!, ["COMMERCIAL_ADMIN", "LEGAL_APPROVER", "FINANCE_APPROVER", "SYSTEM_ADMIN"], {
        requireMfaForPrivileged: true,
      });
      const approved = await prisma.$transaction(async (tx) => {
        const edge = await approveReferralChange(
          { edgeId: body.approve_pending_edge_id!, approverUserId: actor!.userId },
          tx
        );
        await appendAuditEvent(
          {
            actorId: actor!.userId,
            actorRole: actor!.role,
            action: "REFERRAL_CHANGE_DUAL_APPROVED",
            entityType: "ReferralEdge",
            entityId: edge.id,
            correlationId: requestId,
            after: edge,
          },
          tx
        );
        return edge;
      });
      return jsonResponse(approved, requestId);
    }

    return await withIdempotency({
      req,
      endpoint: "POST:/v1/referrals",
      actorId: actor!.userId,
      payloadForHash: body,
      requestId,
      execute: async () => {
        const parent = body.parent_influencer_id
          ? await prisma.influencer.findUnique({ where: { id: body.parent_influencer_id } })
          : body.parent_referral_code
            ? await prisma.influencer.findUnique({
                where: { referralCode: body.parent_referral_code.toUpperCase() },
              })
            : null;

        const child = body.child_influencer_id
          ? await prisma.influencer.findUnique({ where: { id: body.child_influencer_id } })
          : body.child_referral_code
            ? await prisma.influencer.findUnique({
                where: { referralCode: body.child_referral_code.toUpperCase() },
              })
            : null;

        if (!parent || !child) {
          throw new DomainError(
            404,
            "INFLUENCER_NOT_FOUND",
            "Influencer Not Found",
            "Both parent and child influencers must be specified and exist"
          );
        }

        if (actor!.role === "INFLUENCER" && actor!.influencerId !== child.id) {
          throw new DomainError(
            403,
            "FORBIDDEN_REFERRAL_LINK",
            "Forbidden Referral Link",
            "An influencer can only declare their own primary referrer"
          );
        }

        const edge = await prisma.$transaction(async (tx) => {
          const created = await createOrProposeReferralEdge(
            {
              parentInfluencerId: parent.id,
              childInfluencerId: child.id,
              effectiveFrom: body.effective_from ? new Date(body.effective_from) : undefined,
              reason: body.reason,
              actorUserId: actor!.userId,
            },
            tx
          );
          await appendAuditEvent(
            {
              actorId: actor!.userId,
              actorRole: actor!.role,
              action:
                created.status === "ACTIVE"
                  ? "REFERRAL_EDGE_CREATED"
                  : "REFERRAL_EDGE_CHANGE_PROPOSED",
              entityType: "ReferralEdge",
              entityId: created.id,
              correlationId: requestId,
              after: created,
              reason: body.reason ?? null,
            },
            tx
          );
          return created;
        });

        return { status: 201, body: edge };
      },
    });
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

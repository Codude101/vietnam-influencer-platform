import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../db";
import { DomainError } from "../api-helpers";
import { dec, HUNDRED, ZERO } from "../decimal";

type DbClient = Prisma.TransactionClient | PrismaClient;

/**
 * Traverses active/pending ancestors starting from `candidateParentId` to guarantee
 * adding `candidateParentId -> childId` NEVER introduces a self-link or cycle (FR-004, AT-02).
 */
export async function assertAcyclicReferral(
  parentInfluencerId: string,
  childInfluencerId: string,
  db: DbClient = prisma
): Promise<void> {
  if (parentInfluencerId === childInfluencerId) {
    throw new DomainError(
      422,
      "REFERRAL_SELF_LINK",
      "Self-Referral Prohibited",
      "An influencer cannot refer themselves"
    );
  }

  const visited = new Set<string>([childInfluencerId]);
  let frontier: string[] = [parentInfluencerId];
  let depth = 0;

  while (frontier.length > 0 && depth < 100) {
    for (const node of frontier) {
      if (visited.has(node)) {
        throw new DomainError(
          409,
          "REFERRAL_CYCLE_DETECTED",
          "Referral Graph Cycle Rejected",
          `Linking ${parentInfluencerId} -> ${childInfluencerId} would create a cycle in the referral graph`
        );
      }
      visited.add(node);
    }

    const parentEdges = await db.referralEdge.findMany({
      where: {
        childInfluencerId: { in: frontier },
        status: { in: ["ACTIVE", "PENDING_DUAL_APPROVAL"] },
      },
      select: { parentInfluencerId: true },
    });

    frontier = parentEdges.map((e) => e.parentInfluencerId);
    depth += 1;
  }
}

export async function createOrProposeReferralEdge(
  params: {
    parentInfluencerId: string;
    childInfluencerId: string;
    effectiveFrom?: Date;
    reason?: string;
    actorUserId?: string;
  },
  db: DbClient = prisma
) {
  await assertAcyclicReferral(params.parentInfluencerId, params.childInfluencerId, db);

  const [parent, child] = await Promise.all([
    db.influencer.findUnique({ where: { id: params.parentInfluencerId } }),
    db.influencer.findUnique({ where: { id: params.childInfluencerId } }),
  ]);

  if (!parent || !child) {
    throw new DomainError(
      404,
      "INFLUENCER_NOT_FOUND",
      "Influencer Not Found",
      "Both parent and child influencers must exist"
    );
  }

  const existingActive = await db.referralEdge.findFirst({
    where: {
      childInfluencerId: params.childInfluencerId,
      status: "ACTIVE",
    },
  });

  // Initial primary referrer assignment -> immediately ACTIVE (single primary referrer enforced via activeChildLock)
  if (!existingActive) {
    return db.referralEdge.create({
      data: {
        parentInfluencerId: params.parentInfluencerId,
        childInfluencerId: params.childInfluencerId,
        status: "ACTIVE",
        activeChildLock: params.childInfluencerId,
        effectiveFrom: params.effectiveFrom ?? new Date(),
        changeReason: params.reason ?? "Initial onboarding referral link",
      },
    });
  }

  if (existingActive.parentInfluencerId === params.parentInfluencerId) {
    throw new DomainError(
      409,
      "DUPLICATE_REFERRAL_EDGE",
      "Referral Edge Already Exists",
      "This influencer is already linked to the specified primary referrer"
    );
  }

  // Changing an existing primary referrer requires dual approval with effective date (FR-004)
  return db.referralEdge.create({
    data: {
      parentInfluencerId: params.parentInfluencerId,
      childInfluencerId: params.childInfluencerId,
      status: "PENDING_DUAL_APPROVAL",
      activeChildLock: null,
      effectiveFrom: params.effectiveFrom ?? new Date(),
      firstApproverId: params.actorUserId ?? null,
      changeReason: params.reason ?? "Effective-date primary referrer change request",
    },
  });
}

export async function approveReferralChange(
  params: {
    edgeId: string;
    approverUserId: string;
  },
  db: DbClient = prisma
) {
  const edge = await db.referralEdge.findUnique({ where: { id: params.edgeId } });
  if (!edge || edge.status !== "PENDING_DUAL_APPROVAL") {
    throw new DomainError(
      404,
      "PENDING_REFERRAL_NOT_FOUND",
      "Pending Referral Change Not Found",
      "Referral edge is not awaiting dual approval"
    );
  }

  await assertAcyclicReferral(edge.parentInfluencerId, edge.childInfluencerId, db);

  if (!edge.firstApproverId) {
    return db.referralEdge.update({
      where: { id: edge.id },
      data: { firstApproverId: params.approverUserId },
    });
  }

  if (edge.firstApproverId === params.approverUserId) {
    throw new DomainError(
      403,
      "DUAL_APPROVAL_SEGREGATION",
      "Dual Approval Segregation Required",
      "Second approver must be a different authorized officer from the first approver"
    );
  }

  const effectiveAt = edge.effectiveFrom > new Date() ? edge.effectiveFrom : new Date();

  // Supersede previous active edge and activate new primary referrer atomically
  await db.referralEdge.updateMany({
    where: {
      childInfluencerId: edge.childInfluencerId,
      status: "ACTIVE",
    },
    data: {
      status: "HISTORICAL",
      activeChildLock: null,
      effectiveTo: effectiveAt,
    },
  });

  return db.referralEdge.update({
    where: { id: edge.id },
    data: {
      status: "ACTIVE",
      activeChildLock: edge.childInfluencerId,
      secondApproverId: params.approverUserId,
      effectiveFrom: effectiveAt,
    },
  });
}

export function validateCrossReferralShares(
  sellerInfluencerId: string,
  partnerInfluencerId: string,
  sellerSharePctInput: string | number,
  partnerSharePctInput: string | number
): { sellerSharePct: ReturnType<typeof dec>; partnerSharePct: ReturnType<typeof dec> } {
  if (sellerInfluencerId === partnerInfluencerId) {
    throw new DomainError(
      422,
      "SELF_COLLAB_PROHIBITED",
      "Invalid Cross-Referral Collaboration",
      "Seller and partner must be distinct influencers"
    );
  }
  const sellerSharePct = dec(sellerSharePctInput);
  const partnerSharePct = dec(partnerSharePctInput);

  if (sellerSharePct.lte(ZERO) || partnerSharePct.lte(ZERO)) {
    throw new DomainError(
      422,
      "INVALID_COLLAB_SHARES",
      "Invalid Cross-Referral Split",
      "Both seller and partner shares must be strictly greater than 0%"
    );
  }

  if (sellerSharePct.plus(partnerSharePct).gt(HUNDRED)) {
    throw new DomainError(
      422,
      "COLLAB_POOL_EXCEEDED",
      "Cross-Referral Pool Exceeds 100%",
      `Combined split (${sellerSharePct.toFixed(2)}% + ${partnerSharePct.toFixed(2)}%) cannot exceed 100% of the single approved sale pool`
    );
  }

  return { sellerSharePct, partnerSharePct };
}

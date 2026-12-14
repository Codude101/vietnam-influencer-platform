import type {
  ApprovedClaim,
  Influencer,
  ParticipantContract,
  Product,
  ProfessionalCredential,
  Prisma,
  PrismaClient,
} from "@prisma/client";
import { prisma } from "../db";

type DbClient = Prisma.TransactionClient | PrismaClient;

export interface GateCheckResult {
  allowed: boolean;
  exceptionCode?:
    | "RUNTIME_KILL_SWITCH"
    | "EXPIRED_AUTHORIZATION"
    | "UNAUTHORIZED_MLM"
    | "UNAPPROVED_SKU"
    | "UNAPPROVED_CLAIM"
    | "PHYSICIAN_PATIENT_INCENTIVE"
    | "EXPIRED_CREDENTIAL"
    | "INFLUENCER_INELIGIBLE";
  reason?: string;
}

export async function checkKillSwitch(
  targets: Array<{ targetType: string; targetKey: string }>,
  db: DbClient = prisma
): Promise<GateCheckResult> {
  if (targets.length === 0) return { allowed: true };
  const switches = await db.runtimeKillSwitch.findMany({
    where: {
      isBlocked: true,
      OR: targets.map((t) => ({ targetType: t.targetType, targetKey: t.targetKey })),
    },
  });
  if (switches.length > 0) {
    const first = switches[0];
    return {
      allowed: false,
      exceptionCode: "RUNTIME_KILL_SWITCH",
      reason: `Runtime kill-switch active for ${first.targetType}:${first.targetKey}${
        first.reason ? ` (${first.reason})` : ""
      }`,
    };
  }
  return { allowed: true };
}

/**
 * Fail-closed regulatory authorization check (SRS Section 2, FR-009, AT-05, AT-15):
 * Absent, pending, suspended, revoked, or expired authorization -> FAIL CLOSED.
 */
export async function checkRegulatoryAuthorization(
  params: {
    country: string;
    scopeType: "OPERATING_MODE" | "COUNTRY" | "PARTICIPANT_CATEGORY" | "SKU";
    scopeKey: string;
    at: Date;
  },
  db: DbClient = prisma
): Promise<GateCheckResult> {
  const killCheck = await checkKillSwitch(
    [
      { targetType: "GEOGRAPHY", targetKey: params.country },
      { targetType: params.scopeType, targetKey: params.scopeKey },
    ],
    db
  );
  if (!killCheck.allowed) return killCheck;

  const auth = await db.regulatoryAuthorization.findUnique({
    where: {
      country_scopeType_scopeKey: {
        country: params.country,
        scopeType: params.scopeType,
        scopeKey: params.scopeKey,
      },
    },
  });

  if (!auth) {
    return {
      allowed: false,
      exceptionCode:
        params.scopeKey === "REGULATED_MLM" ? "UNAUTHORIZED_MLM" : "EXPIRED_AUTHORIZATION",
      reason: `Missing regulatory authorization for ${params.country}/${params.scopeType}/${params.scopeKey}`,
    };
  }

  if (auth.authorizationStatus !== "APPROVED") {
    return {
      allowed: false,
      exceptionCode:
        params.scopeKey === "REGULATED_MLM" ? "UNAUTHORIZED_MLM" : "EXPIRED_AUTHORIZATION",
      reason: `Authorization ${auth.referenceNumber} for ${params.scopeKey} has status ${auth.authorizationStatus}`,
    };
  }

  if (!auth.referenceNumber || !auth.evidenceChecksum) {
    return {
      allowed: false,
      exceptionCode: "EXPIRED_AUTHORIZATION",
      reason: `Authorization for ${params.scopeKey} lacks reference number or evidence checksum`,
    };
  }

  if (params.at < auth.effectiveFrom) {
    return {
      allowed: false,
      exceptionCode: "EXPIRED_AUTHORIZATION",
      reason: `Authorization ${auth.referenceNumber} is not effective until ${auth.effectiveFrom.toISOString()}`,
    };
  }

  if (auth.effectiveTo && params.at > auth.effectiveTo) {
    return {
      allowed: false,
      exceptionCode: "EXPIRED_AUTHORIZATION",
      reason: `Authorization ${auth.referenceNumber} expired on ${auth.effectiveTo.toISOString()}`,
    };
  }

  return { allowed: true };
}

/**
 * Product & Advertising Claim Gate (SRS Section 2, FR-005, AT-07):
 * Product authorization and advertising claim approval are strictly separate gates.
 */
export async function checkProductAndClaimGate(
  params: {
    sku: string;
    claimCode?: string | null;
    country: string;
    at: Date;
  },
  db: DbClient = prisma
): Promise<{
  gate: GateCheckResult;
  product?: Product;
  claim?: ApprovedClaim | null;
}> {
  const killSwitch = await checkKillSwitch(
    [{ targetType: "SKU", targetKey: params.sku }],
    db
  );
  if (!killSwitch.allowed) {
    return { gate: killSwitch };
  }

  const product = await db.product.findUnique({ where: { sku: params.sku } });
  if (!product) {
    return {
      gate: {
        allowed: false,
        exceptionCode: "UNAPPROVED_SKU",
        reason: `Unknown SKU ${params.sku}`,
      },
    };
  }

  if (
    !product.commercialActive ||
    product.authorizationStatus !== "APPROVED" ||
    product.legalClassification === "UNVERIFIED" ||
    !product.declarationDocId
  ) {
    return {
      product,
      gate: {
        allowed: false,
        exceptionCode: "UNAPPROVED_SKU",
        reason: `SKU ${params.sku} failed regulatory gate (status=${product.authorizationStatus}, classification=${product.legalClassification}, active=${product.commercialActive})`,
      },
    };
  }

  if (product.approvedFrom && params.at < product.approvedFrom) {
    return {
      product,
      gate: {
        allowed: false,
        exceptionCode: "UNAPPROVED_SKU",
        reason: `SKU ${params.sku} approval not yet effective`,
      },
    };
  }

  if (product.approvedUntil && params.at > product.approvedUntil) {
    return {
      product,
      gate: {
        allowed: false,
        exceptionCode: "UNAPPROVED_SKU",
        reason: `SKU ${params.sku} regulatory approval expired on ${product.approvedUntil.toISOString()}`,
      },
    };
  }

  // Separate Advertising Claim Gate (FR-005 / AT-07)
  if (params.claimCode) {
    const claim = await db.approvedClaim.findUnique({
      where: { claimCode: params.claimCode },
    });
    if (
      !claim ||
      claim.productId !== product.id ||
      claim.approvalStatus !== "APPROVED" ||
      claim.publicationStatus !== "PUBLISHED" ||
      (claim.expiresAt && params.at > claim.expiresAt)
    ) {
      return {
        product,
        claim: claim ?? null,
        gate: {
          allowed: false,
          exceptionCode: "UNAPPROVED_CLAIM",
          reason: `Advertising claim ${params.claimCode} is unapproved, unpublished, or expired for SKU ${params.sku}`,
        },
      };
    }
    return { product, claim, gate: { allowed: true } };
  }

  return { product, claim: null, gate: { allowed: true } };
}

/**
 * Influencer, Contract & Healthcare Professional Restriction Gate (FR-002, FR-003, AT-06):
 * Physicians are excluded from patient-linked commissions and disabled from incentives by default.
 */
export async function checkInfluencerAndProfessionalGate(
  params: {
    influencer: Influencer & {
      user: { status: string; otpVerifiedAt: Date | null };
      contracts: ParticipantContract[];
      credentials: ProfessionalCredential[];
    };
    isPatientReferral: boolean;
    at: Date;
  },
  db: DbClient = prisma
): Promise<GateCheckResult> {
  const { influencer, isPatientReferral, at } = params;

  const killCheck = await checkKillSwitch(
    [
      { targetType: "CATEGORY", targetKey: influencer.category },
      { targetType: "GEOGRAPHY", targetKey: influencer.region },
      { targetType: "GEOGRAPHY", targetKey: influencer.country },
    ],
    db
  );
  if (!killCheck.allowed) return killCheck;

  if (
    influencer.user.status !== "ACTIVE" ||
    !influencer.user.otpVerifiedAt ||
    influencer.eligibilityStatus !== "ELIGIBLE"
  ) {
    return {
      allowed: false,
      exceptionCode: "INFLUENCER_INELIGIBLE",
      reason: `Influencer ${influencer.referralCode} is not eligible (status=${influencer.eligibilityStatus})`,
    };
  }

  const activeContract = influencer.contracts.find(
    (c) => c.status === "ACTIVE" && c.acceptedAt <= at && !c.terminatedAt
  );
  if (!activeContract) {
    return {
      allowed: false,
      exceptionCode: "INFLUENCER_INELIGIBLE",
      reason: `Influencer ${influencer.referralCode} has no active accepted participant contract`,
    };
  }

  // Healthcare / Physician restriction check (Law 15/2023/QH15, SRS Section 2, FR-002, AT-06)
  if (influencer.category === "PHYSICIAN") {
    if (isPatientReferral) {
      return {
        allowed: false,
        exceptionCode: "PHYSICIAN_PATIENT_INCENTIVE",
        reason: "Physician patient-referral commissions are strictly prohibited (Law 15/2023/QH15)",
      };
    }
    const hasExplicitNonPatientAuth = await checkRegulatoryAuthorization(
      {
        country: influencer.country,
        scopeType: "PARTICIPANT_CATEGORY",
        scopeKey: "PHYSICIAN",
        at,
      },
      db
    );
    const allBlocked =
      influencer.credentials.length === 0 ||
      influencer.credentials.some((c) => c.patientIncentiveBlocked);
    if (!hasExplicitNonPatientAuth.allowed || allBlocked) {
      return {
        allowed: false,
        exceptionCode: "PHYSICIAN_PATIENT_INCENTIVE",
        reason: "Physician commercial incentives are disabled by default under compliance policy",
      };
    }
  }

  if (
    isPatientReferral &&
    influencer.credentials.some((c) => c.patientIncentiveBlocked)
  ) {
    return {
      allowed: false,
      exceptionCode: "PHYSICIAN_PATIENT_INCENTIVE",
      reason: "Healthcare practitioner patient-linked incentives are prohibited",
    };
  }

  // Check expiring / expired professional credentials for credentialed categories
  const expiredCred = influencer.credentials.find(
    (c) =>
      c.verificationStatus === "EXPIRED" ||
      (c.expiresAt !== null && at > c.expiresAt)
  );
  if (expiredCred) {
    return {
      allowed: false,
      exceptionCode: "EXPIRED_CREDENTIAL",
      reason: `Professional credential ${expiredCred.licenseNumber} expired`,
    };
  }

  return { allowed: true };
}

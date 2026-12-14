import { NextRequest } from "next/server";
import { prisma } from "./db";
import { verifyJwt } from "./crypto";

export const ROLES = [
  "INFLUENCER",
  "REGIONAL_MANAGER",
  "COMMERCIAL_ADMIN",
  "FINANCE_APPROVER",
  "LEGAL_APPROVER",
  "SUPPORT",
  "SYSTEM_ADMIN",
  "AUDITOR",
] as const;

export type Role = (typeof ROLES)[number];

export const PRIVILEGED_MFA_ROLES: readonly Role[] = [
  "COMMERCIAL_ADMIN",
  "FINANCE_APPROVER",
  "LEGAL_APPROVER",
  "SYSTEM_ADMIN",
];

export interface AuthActor {
  userId: string;
  email: string;
  role: Role;
  influencerId: string | null;
  managedRegion: string | null;
  mfaVerified: boolean;
  locale: "vi" | "en";
}

export class AuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function authenticateRequest(
  req: NextRequest,
  options: { optional?: boolean } = {}
): Promise<AuthActor | null> {
  const authHeader = req.headers.get("authorization");
  const cookieToken = req.cookies.get("vn_auth_token")?.value;
  const rawToken =
    authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : cookieToken ?? null;

  if (!rawToken) {
    if (options.optional) return null;
    throw new AuthError(401, "UNAUTHENTICATED", "Missing or invalid OAuth2/JWT bearer token");
  }

  const claims = verifyJwt(rawToken);
  if (!claims) {
    if (options.optional) return null;
    throw new AuthError(401, "INVALID_TOKEN", "Expired or invalid bearer token");
  }

  const user = await prisma.user.findUnique({
    where: { id: claims.sub },
    include: { influencer: { select: { id: true } } },
  });

  if (!user || user.status !== "ACTIVE") {
    throw new AuthError(403, "ACCOUNT_INACTIVE", "User account is inactive or suspended");
  }

  return {
    userId: user.id,
    email: user.email,
    role: user.role as Role,
    influencerId: user.influencer?.id ?? null,
    managedRegion: user.managedRegion ?? null,
    mfaVerified: Boolean(claims.mfaVerified || user.mfaVerified),
    locale: user.locale === "en" ? "en" : "vi",
  };
}

export function requireRoles(
  actor: AuthActor,
  allowedRoles: readonly Role[],
  options: { requireMfaForPrivileged?: boolean } = {}
): void {
  if (!allowedRoles.includes(actor.role)) {
    throw new AuthError(
      403,
      "FORBIDDEN_ROLE",
      `Role ${actor.role} is not authorized for this resource (allowed: ${allowedRoles.join(", ")})`
    );
  }
  if (
    options.requireMfaForPrivileged &&
    PRIVILEGED_MFA_ROLES.includes(actor.role) &&
    !actor.mfaVerified
  ) {
    throw new AuthError(
      403,
      "MFA_REQUIRED",
      `MFA verification is required for privileged role ${actor.role}`
    );
  }
}

/**
 * Resource-level authorization check (SRS Section 3 & AT-11):
 * Ensures Influencer A cannot access Influencer B's records by changing IDs.
 */
export function assertCanAccessInfluencer(
  actor: AuthActor,
  targetInfluencerId: string,
  targetRegion?: string | null
): void {
  if (actor.role === "INFLUENCER") {
    if (actor.influencerId !== targetInfluencerId) {
      throw new AuthError(
        403,
        "RESOURCE_FORBIDDEN",
        "Influencers can only access their own scoped profile and performance records"
      );
    }
    return;
  }
  if (actor.role === "REGIONAL_MANAGER") {
    if (actor.managedRegion && targetRegion && actor.managedRegion !== targetRegion) {
      throw new AuthError(
        403,
        "REGION_FORBIDDEN",
        `Regional manager (${actor.managedRegion}) cannot access records in ${targetRegion}`
      );
    }
  }
}

export function maskEmail(email: string | null | undefined): string {
  if (!email) return "***";
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "***";
  if (phone.length <= 4) return "***";
  return `${phone.slice(0, 3)}****${phone.slice(-3)}`;
}

export function maskPiiForRole<
  T extends {
    email?: string | null;
    phone?: string | null;
    taxCode?: string | null;
    bankAccountMasked?: string | null;
  }
>(record: T, actorRole: Role): T {
  // Support, Regional Manager, and Auditor receive masked PII per SRS Section 3 & NFR-09
  if (
    actorRole === "SUPPORT" ||
    actorRole === "REGIONAL_MANAGER" ||
    actorRole === "AUDITOR"
  ) {
    return {
      ...record,
      ...(record.email !== undefined ? { email: maskEmail(record.email) } : {}),
      ...(record.phone !== undefined ? { phone: maskPhone(record.phone) } : {}),
      ...(record.taxCode !== undefined
        ? { taxCode: record.taxCode ? `***${record.taxCode.slice(-3)}` : null }
        : {}),
      ...(record.bankAccountMasked !== undefined && actorRole === "REGIONAL_MANAGER"
        ? { bankAccountMasked: null }
        : {}),
    };
  }
  return record;
}

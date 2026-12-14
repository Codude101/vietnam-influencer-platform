import { NextRequest } from "next/server";
import { z } from "zod";
import QRCode from "qrcode";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { sha256Hex, signJwt } from "@/lib/crypto";
import { appendAuditEvent, recordOutboxEvent } from "@/lib/audit";
import {
  authenticateRequest,
  maskPiiForRole,
  requireRoles,
} from "@/lib/auth";
import {
  buildCursorPage,
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
  parseCursorPagination,
  withIdempotency,
} from "@/lib/api-helpers";
import { createOrProposeReferralEdge } from "@/lib/engine/referral-graph";

const createInfluencerSchema = z.object({
  email: z.string().email(),
  phone: z.string().min(8).max(20),
  full_name: z.string().min(2),
  public_alias: z.string().min(2).optional(),
  referral_code: z
    .string()
    .regex(/^[A-Za-z0-9_-]{4,24}$/)
    .optional(),
  otp_challenge_id: z.string().uuid(),
  category: z
    .enum([
      "ATHLETE",
      "COACH",
      "FITNESS_CREATOR",
      "NUTRITIONIST",
      "PHYSICIAN",
      "PHARMACIST",
      "CLUB_LEADER",
    ])
    .default("FITNESS_CREATOR"),
  region: z.enum(["NORTH", "CENTRAL", "SOUTH"]).default("SOUTH"),
  province: z.string().optional(),
  locale: z.enum(["vi", "en"]).default("vi"),
  ranking_opt_in: z.boolean().default(true),
  consent_version: z.string().min(1).default("VN-PRIVACY-2026.1"),
  contract_terms_version: z.string().min(1).default("VN-PARTICIPANT-2026.1"),
  accept_contract: z.boolean().default(true),
  referred_by_code: z.string().optional().nullable(),
  bank_name: z.string().optional(),
  bank_account_masked: z.string().optional(),
  tax_code: z.string().optional(),
  credential: z
    .object({
      credential_type: z.enum([
        "MEDICAL_LICENSE",
        "NUTRITION_CERT",
        "COACHING_CERT",
        "PHARMACY_LICENSE",
      ]),
      license_number: z.string().min(3),
      issuing_authority: z.string().min(2),
      expires_at: z.string().datetime().optional(),
    })
    .optional(),
});

/**
 * GET /v1/influencers — Cursor-paginated influencer directory (RBAC + PII masking enforced)
 */
export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, [
      "COMMERCIAL_ADMIN",
      "FINANCE_APPROVER",
      "LEGAL_APPROVER",
      "REGIONAL_MANAGER",
      "SUPPORT",
      "SYSTEM_ADMIN",
      "AUDITOR",
    ]);

    const { cursor, limit } = parseCursorPagination(req);
    const regionFilter =
      actor!.role === "REGIONAL_MANAGER" && actor!.managedRegion
        ? actor!.managedRegion
        : req.nextUrl.searchParams.get("region") || undefined;
    const categoryFilter = req.nextUrl.searchParams.get("category") || undefined;
    const statusFilter = req.nextUrl.searchParams.get("status") || undefined;

    const rows = await prisma.influencer.findMany({
      where: {
        ...(regionFilter ? { region: regionFilter } : {}),
        ...(categoryFilter ? { category: categoryFilter } : {}),
        ...(statusFilter ? { eligibilityStatus: statusFilter } : {}),
      },
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: { createdAt: "desc" },
      include: {
        user: { select: { email: true, phone: true, fullName: true, locale: true } },
        contracts: { where: { status: "ACTIVE" }, take: 1 },
        credentials: true,
      },
    });

    const page = buildCursorPage(rows, limit);
    const sanitized = page.items.map((inf) => {
      const masked = maskPiiForRole(
        {
          email: inf.user.email,
          phone: inf.user.phone,
          taxCode: inf.taxCode,
          bankAccountMasked: inf.bankAccountMasked,
        },
        actor!.role
      );
      return {
        id: inf.id,
        referral_code: inf.referralCode,
        full_name: inf.user.fullName,
        public_alias: inf.publicAlias,
        email: masked.email,
        phone: masked.phone,
        category: inf.category,
        region: inf.region,
        province: inf.province,
        eligibility_status: inf.eligibilityStatus,
        ranking_opt_in: inf.rankingOptIn,
        training_completed: inf.trainingCompleted,
        tax_code: masked.taxCode,
        bank_account_masked: masked.bankAccountMasked,
        active_contract_version: inf.contracts[0]?.termsVersion ?? null,
        credentials: inf.credentials,
        created_at: inf.createdAt.toISOString(),
      };
    });

    return jsonResponse(
      { items: sanitized, next_cursor: page.next_cursor },
      requestId
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

/**
 * POST /v1/influencers — Normative onboarding endpoint (FR-001, FR-002, FR-003, AT-01)
 */
export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    const rawBody = await req.json();
    const body = createInfluencerSchema.parse(rawBody);

    return await withIdempotency({
      req,
      endpoint: "POST:/v1/influencers",
      payloadForHash: body,
      requestId,
      execute: async () => {
        const emailNorm = body.email.trim().toLowerCase();
        const phoneNorm = body.phone.trim();

        // 1. Verify OTP challenge was completed for either email or phone (FR-001 / AT-01)
        const otp = await prisma.otpChallenge.findUnique({
          where: { id: body.otp_challenge_id },
        });
        if (
          !otp ||
          !otp.verifiedAt ||
          (otp.target !== emailNorm && otp.target !== phoneNorm.toLowerCase())
        ) {
          throw new DomainError(
            422,
            "OTP_UNVERIFIED",
            "OTP Verification Required",
            "Email or phone must have a verified OTP challenge before creating an influencer"
          );
        }

        // 2. Enforce unique email, phone, and referralCode
        const duplicateUser = await prisma.user.findFirst({
          where: { OR: [{ email: emailNorm }, { phone: phoneNorm }] },
        });
        if (duplicateUser) {
          throw new DomainError(
            409,
            "ACCOUNT_ALREADY_EXISTS",
            "Duplicate Account",
            "An account with this email or phone number already exists"
          );
        }

        const generatedCode =
          body.referral_code?.toUpperCase() ??
          `VN${body.full_name
            .replace(/[^A-Za-z0-9]/g, "")
            .toUpperCase()
            .slice(0, 5)}${Math.floor(1000 + Math.random() * 9000)}`;

        const existingCode = await prisma.influencer.findUnique({
          where: { referralCode: generatedCode },
        });
        if (existingCode) {
          throw new DomainError(
            409,
            "REFERRAL_CODE_TAKEN",
            "Referral Code Already Exists",
            `Referral code ${generatedCode} is already registered`
          );
        }

        const ipAddress =
          req.headers.get("x-forwarded-for") ?? req.headers.get("x-real-ip") ?? "127.0.0.1";
        const userAgent = req.headers.get("user-agent") ?? "vn-influencer-client/1.0";

        // Physicians default to RESTRICTED for commercial incentives unless explicitly reviewed (FR-002)
        const initialEligibility =
          body.category === "PHYSICIAN"
            ? "RESTRICTED"
            : body.accept_contract
              ? "ELIGIBLE"
              : "PENDING";

        const created = await prisma.$transaction(async (tx) => {
          const user = await tx.user.create({
            data: {
              email: emailNorm,
              phone: phoneNorm,
              fullName: body.full_name,
              role: "INFLUENCER",
              status: "ACTIVE",
              locale: body.locale,
              otpVerifiedAt: otp.verifiedAt,
            },
          });

          const influencer = await tx.influencer.create({
            data: {
              userId: user.id,
              referralCode: generatedCode,
              publicAlias: body.public_alias ?? body.full_name.split(" ").slice(-2).join(" "),
              rankingOptIn: body.ranking_opt_in,
              category: body.category,
              eligibilityStatus: initialEligibility,
              region: body.region,
              province: body.province ?? null,
              country: "VN",
              consentVersion: body.consent_version,
              consentCapturedAt: new Date(),
              bankName: body.bank_name ?? null,
              bankAccountMasked: body.bank_account_masked ?? null,
              taxCode: body.tax_code ?? null,
              trainingCompleted: body.accept_contract,
            },
          });

          if (body.accept_contract) {
            await tx.participantContract.create({
              data: {
                influencerId: influencer.id,
                termsVersion: body.contract_terms_version,
                termsContentHash: sha256Hex(
                  `TERMS:${body.contract_terms_version}:VN:137-2026`
                ),
                status: "ACTIVE",
                ipAddress,
                userAgent,
                deviceMetadata: JSON.stringify({ locale: body.locale }),
              },
            });
          }

          if (body.credential || body.category === "PHYSICIAN") {
            await tx.professionalCredential.create({
              data: {
                influencerId: influencer.id,
                credentialType: body.credential?.credential_type ?? "MEDICAL_LICENSE",
                licenseNumber: body.credential?.license_number ?? `PENDING-${generatedCode}`,
                issuingAuthority: body.credential?.issuing_authority ?? "Ministry of Health VN",
                expiresAt: body.credential?.expires_at
                  ? new Date(body.credential.expires_at)
                  : null,
                verificationStatus: "PENDING",
                // FR-002: Physician incentives disabled by default!
                patientIncentiveBlocked: true,
              },
            });
          }

          if (body.referred_by_code) {
            const parent = await tx.influencer.findUnique({
              where: { referralCode: body.referred_by_code.toUpperCase() },
            });
            if (parent) {
              await createOrProposeReferralEdge(
                {
                  parentInfluencerId: parent.id,
                  childInfluencerId: influencer.id,
                  reason: `Referred at registration via code ${parent.referralCode}`,
                },
                tx
              );
            }
          }

          if (initialEligibility === "ELIGIBLE") {
            await recordOutboxEvent(
              {
                eventType: "influencer.approved",
                aggregateType: "Influencer",
                aggregateId: influencer.id,
                correlationId: requestId,
                payload: {
                  influencerId: influencer.id,
                  referralCode: influencer.referralCode,
                  category: influencer.category,
                },
              },
              tx
            );
          }

          await appendAuditEvent(
            {
              actorId: user.id,
              actorRole: "INFLUENCER",
              action: "INFLUENCER_REGISTERED",
              entityType: "Influencer",
              entityId: influencer.id,
              correlationId: requestId,
              after: {
                referralCode: influencer.referralCode,
                category: influencer.category,
                eligibilityStatus: influencer.eligibilityStatus,
                contractVersion: body.accept_contract ? body.contract_terms_version : null,
              },
            },
            tx
          );

          return { user, influencer };
        });

        const shareUrl = `https://shop.vn-sportsnutrition.vn/?ref=${created.influencer.referralCode}`;
        const qrDataUrl = await QRCode.toDataURL(shareUrl, { margin: 1, width: 220 });
        const accessToken = signJwt({
          sub: created.user.id,
          email: created.user.email,
          role: "INFLUENCER",
          influencerId: created.influencer.id,
          managedRegion: null,
          mfaVerified: false,
          locale: body.locale,
        });

        return {
          status: 201,
          body: {
            id: created.influencer.id,
            user_id: created.user.id,
            referral_code: created.influencer.referralCode,
            category: created.influencer.category,
            eligibility_status: created.influencer.eligibilityStatus,
            share_url: shareUrl,
            qr_code_data_url: qrDataUrl,
            access_token: accessToken,
          },
        };
      },
    });
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

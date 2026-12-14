import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { signJwt } from "@/lib/crypto";
import { authenticateRequest } from "@/lib/auth";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

/**
 * GET /v1/auth/session — returns active session actor + list of demo personas in non-prod
 * POST /v1/auth/session — switches persona or signs in by userId/email in non-prod demo mode
 */
export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req, { optional: true });
    const personas =
      process.env.NODE_ENV !== "production"
        ? await prisma.user.findMany({
            where: { status: "ACTIVE" },
            orderBy: [{ role: "asc" }, { createdAt: "asc" }],
            take: 25,
            select: {
              id: true,
              email: true,
              fullName: true,
              role: true,
              managedRegion: true,
              mfaVerified: true,
              locale: true,
              influencer: {
                select: {
                  id: true,
                  referralCode: true,
                  category: true,
                  region: true,
                  eligibilityStatus: true,
                },
              },
            },
          })
        : [];

    return jsonResponse({ actor, personas }, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

const sessionSwitchSchema = z.object({
  user_id: z.string().uuid().optional(),
  email: z.string().email().optional(),
  mfa_verified: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    if (process.env.NODE_ENV === "production") {
      throw new DomainError(403, "DEMO_DISABLED", "Demo Session Disabled", "Use OAuth2/OTP flow in production");
    }

    const body = sessionSwitchSchema.parse(await req.json());
    const user = body.user_id
      ? await prisma.user.findUnique({
          where: { id: body.user_id },
          include: { influencer: { select: { id: true, referralCode: true } } },
        })
      : body.email
        ? await prisma.user.findUnique({
            where: { email: body.email.toLowerCase() },
            include: { influencer: { select: { id: true, referralCode: true } } },
          })
        : null;

    if (!user) {
      throw new DomainError(404, "USER_NOT_FOUND", "User Not Found", "Specified user account was not found");
    }

    const mfaVerified = body.mfa_verified ?? user.mfaVerified ?? true;
    const token = signJwt({
      sub: user.id,
      email: user.email,
      role: user.role,
      influencerId: user.influencer?.id ?? null,
      managedRegion: user.managedRegion ?? null,
      mfaVerified,
      locale: user.locale === "en" ? "en" : "vi",
    });

    const res = jsonResponse(
      {
        access_token: token,
        token_type: "Bearer",
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          role: user.role,
          influencerId: user.influencer?.id ?? null,
          referralCode: user.influencer?.referralCode ?? null,
          mfaVerified,
        },
      },
      requestId
    );

    res.cookies.set("vn_auth_token", token, {
      httpOnly: false,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 12,
    });
    return res;
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { sha256Hex, signJwt } from "@/lib/crypto";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

const otpVerifySchema = z.object({
  challenge_id: z.string().uuid().optional(),
  target: z.string().min(3),
  code: z.string().length(6),
});

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const body = otpVerifySchema.parse(await req.json());
    const target = body.target.trim().toLowerCase();

    const challenge = body.challenge_id
      ? await prisma.otpChallenge.findUnique({ where: { id: body.challenge_id } })
      : await prisma.otpChallenge.findFirst({
          where: { target, verifiedAt: null },
          orderBy: { createdAt: "desc" },
        });

    if (!challenge || challenge.target !== target) {
      throw new DomainError(404, "OTP_NOT_FOUND", "OTP Challenge Not Found", "No matching OTP challenge found");
    }
    if (challenge.verifiedAt) {
      throw new DomainError(409, "OTP_ALREADY_USED", "OTP Already Used", "This OTP code has already been redeemed");
    }
    if (challenge.expiresAt < new Date()) {
      throw new DomainError(410, "OTP_EXPIRED", "OTP Expired", "Verification code has expired");
    }
    if (challenge.attempts >= 5) {
      throw new DomainError(429, "OTP_MAX_ATTEMPTS", "Too Many Attempts", "Maximum OTP verification attempts exceeded");
    }

    const expectedHash = sha256Hex(`${target}:${body.code}`);
    if (expectedHash !== challenge.codeHash) {
      await prisma.otpChallenge.update({
        where: { id: challenge.id },
        data: { attempts: challenge.attempts + 1 },
      });
      throw new DomainError(422, "OTP_INVALID", "Invalid OTP Code", "The verification code entered is incorrect");
    }

    const verified = await prisma.otpChallenge.update({
      where: { id: challenge.id },
      data: { verifiedAt: new Date() },
    });

    // If user already exists, issue fresh bearer token (e.g. LOGIN or MFA step-up)
    const user = await prisma.user.findFirst({
      where: { OR: [{ email: target }, { phone: target }] },
      include: { influencer: { select: { id: true } } },
    });

    let accessToken: string | undefined;
    if (user) {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          otpVerifiedAt: user.otpVerifiedAt ?? new Date(),
          ...(challenge.purpose === "MFA" ? { mfaVerified: true } : {}),
        },
      });
      accessToken = signJwt({
        sub: user.id,
        email: user.email,
        role: user.role,
        influencerId: user.influencer?.id ?? null,
        managedRegion: user.managedRegion ?? null,
        mfaVerified: challenge.purpose === "MFA" ? true : user.mfaVerified,
        locale: user.locale === "en" ? "en" : "vi",
      });
    }

    return jsonResponse(
      {
        verified: true,
        challenge_id: verified.id,
        verified_at: verified.verifiedAt?.toISOString(),
        ...(accessToken ? { access_token: accessToken, token_type: "Bearer" } : {}),
      },
      requestId
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

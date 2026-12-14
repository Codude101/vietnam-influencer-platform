import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { sha256Hex } from "@/lib/crypto";
import {
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

const otpReqSchema = z.object({
  target: z.string().min(3),
  channel: z.enum(["EMAIL", "SMS", "ZALO_ZNS"]).default("SMS"),
  purpose: z.enum(["REGISTRATION", "LOGIN", "MFA"]).default("REGISTRATION"),
});

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const body = otpReqSchema.parse(await req.json());
    const target = body.target.trim().toLowerCase();
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    const challenge = await prisma.otpChallenge.create({
      data: {
        target,
        channel: body.channel,
        purpose: body.purpose,
        codeHash: sha256Hex(`${target}:${code}`),
        devPlainCode: process.env.NODE_ENV === "production" ? null : code,
        expiresAt,
      },
    });

    return jsonResponse(
      {
        challenge_id: challenge.id,
        target,
        channel: challenge.channel,
        expires_at: challenge.expiresAt.toISOString(),
        // Exposed only in non-production local simulator so onboarding & AT-01 can verify OTP seamlessly
        ...(process.env.NODE_ENV !== "production" ? { dev_otp_code: code } : {}),
      },
      requestId,
      201
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

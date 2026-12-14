import { NextRequest } from "next/server";
import { verifyWebhookSignature } from "@/lib/crypto";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import { normalizeOrderWebhook } from "@/lib/engine/webhook-adapters";
import { processOrderWebhookEvent } from "@/lib/engine/commission-engine";
import {
  getRequestId,
  handleApiError,
  jsonResponse,
  problemResponse,
} from "@/lib/api-helpers";

/**
 * GET /v1/orders/webhook — Lists recent ingested orders for troubleshooting & admin views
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
      "SUPPORT",
      "SYSTEM_ADMIN",
      "AUDITOR",
      "REGIONAL_MANAGER",
    ]);

    const orders = await prisma.order.findMany({
      orderBy: { paidAt: "desc" },
      take: 40,
      include: {
        items: true,
        attributions: {
          include: { influencer: { select: { referralCode: true, publicAlias: true } } },
        },
        commissions: {
          include: { beneficiary: { select: { referralCode: true } } },
        },
      },
    });

    return jsonResponse({ items: orders }, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

/**
 * POST /v1/orders/webhook — Normative HMAC-signed idempotent order/refund webhook ingestion
 * (FR-006, FR-007, FR-008, AT-03, AT-04)
 */
export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const rawBody = await req.text();

    const sigHeader =
      req.headers.get("x-webhook-signature") ??
      req.headers.get("x-shopify-hmac-sha256") ??
      req.headers.get("x-haravan-hmacsha256");
    const tsHeader = req.headers.get("x-webhook-timestamp");

    // Step 1 (Normative): Authenticate webhook signature & replay window
    const sigVerification = verifyWebhookSignature({
      rawBody,
      signatureHeader: sigHeader,
      timestampHeader: tsHeader,
    });

    if (!sigVerification.valid) {
      return problemResponse({
        status: 401,
        code: "INVALID_WEBHOOK_SIGNATURE",
        title: "Webhook Signature Verification Failed",
        detail: sigVerification.reason ?? "Invalid HMAC signature",
        requestId,
        instance: req.nextUrl.pathname,
      });
    }

    const parsedJson = JSON.parse(rawBody) as Record<string, unknown>;
    const normalized = normalizeOrderWebhook(parsedJson, {
      providerHint:
        req.headers.get("x-webhook-provider") ??
        (req.headers.get("x-shopify-topic") ? "shopify" : null),
      topicHint: req.headers.get("x-shopify-topic"),
      idempotencyHeader: req.headers.get("idempotency-key"),
    });

    const result = await processOrderWebhookEvent({
      event: normalized,
      correlationId: requestId,
      requestUplineEvaluation: Boolean(parsedJson.request_upline_evaluation),
    });

    return jsonResponse(result, requestId, result.idempotentReplay ? 200 : 201, {
      ...(result.idempotentReplay ? { "X-Idempotent-Replay": "true" } : {}),
    });
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

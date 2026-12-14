import { NextRequest } from "next/server";
import { signWebhookPayload } from "@/lib/crypto";
import { authenticateRequest } from "@/lib/auth";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

/**
 * POST /v1/orders/dev-sign — Non-production helper so the UI Webhook Simulator
 * can compute valid HMAC-SHA256 headers and submit real signed requests to /v1/orders/webhook.
 */
export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    if (process.env.NODE_ENV === "production") {
      throw new DomainError(403, "DEV_ONLY", "Development Endpoint Disabled", "Disabled in production");
    }
    await authenticateRequest(req);
    const payload = await req.json();
    const rawBody = JSON.stringify(payload);
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signWebhookPayload(rawBody, timestamp);

    return jsonResponse(
      {
        raw_body: rawBody,
        timestamp: String(timestamp),
        signature: `sha256=${signature}`,
      },
      requestId
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

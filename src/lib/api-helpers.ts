import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { prisma, ensureDbPragmas } from "./db";
import { AuthError } from "./auth";
import { canonicalHash } from "./crypto";

export function getRequestId(req: NextRequest): string {
  return req.headers.get("x-request-id") ?? `req_${crypto.randomUUID()}`;
}

export function problemResponse(params: {
  status: number;
  code: string;
  title: string;
  detail: string;
  requestId: string;
  instance?: string;
  errors?: unknown;
}): NextResponse {
  const body: Record<string, unknown> = {
    type: `https://api.vn-nutrition.example/problems/${params.code.toLowerCase()}`,
    title: params.title,
    status: params.status,
    code: params.code,
    detail: params.detail,
    request_id: params.requestId,
  };
  if (params.instance) body.instance = params.instance;
  if (params.errors) body.errors = params.errors;

  return new NextResponse(JSON.stringify(body), {
    status: params.status,
    headers: {
      "Content-Type": "application/problem+json",
      "X-Request-Id": params.requestId,
    },
  });
}

export function jsonResponse(
  data: unknown,
  requestId: string,
  status = 200,
  extraHeaders: Record<string, string> = {}
): NextResponse {
  return new NextResponse(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Request-Id": requestId,
      ...extraHeaders,
    },
  });
}

export function handleApiError(err: unknown, req: NextRequest, requestId: string): NextResponse {
  if (err instanceof AuthError) {
    return problemResponse({
      status: err.status,
      code: err.code,
      title: err.status === 401 ? "Authentication Required" : "Access Denied",
      detail: err.message,
      requestId,
      instance: req.nextUrl.pathname,
    });
  }
  if (err instanceof ZodError) {
    return problemResponse({
      status: 422,
      code: "VALIDATION_ERROR",
      title: "Request Validation Failed",
      detail: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      requestId,
      instance: req.nextUrl.pathname,
      errors: err.issues,
    });
  }
  if (err instanceof DomainError) {
    return problemResponse({
      status: err.status,
      code: err.code,
      title: err.title,
      detail: err.message,
      requestId,
      instance: req.nextUrl.pathname,
    });
  }
  const message = err instanceof Error ? err.message : "Internal server error";
  return problemResponse({
    status: 500,
    code: "INTERNAL_ERROR",
    title: "Internal Server Error",
    detail: message,
    requestId,
    instance: req.nextUrl.pathname,
  });
}

export class DomainError extends Error {
  status: number;
  code: string;
  title: string;
  constructor(status: number, code: string, title: string, detail: string) {
    super(detail);
    this.status = status;
    this.code = code;
    this.title = title;
  }
}

export async function withIdempotency<T>(params: {
  req: NextRequest;
  endpoint: string;
  actorId?: string | null;
  payloadForHash: unknown;
  requestId: string;
  execute: () => Promise<{ status: number; body: T }>;
}): Promise<NextResponse> {
  await ensureDbPragmas();
  const key = params.req.headers.get("idempotency-key")?.trim();
  if (!key) {
    const result = await params.execute();
    return jsonResponse(result.body, params.requestId, result.status);
  }

  const scopedKey = `${params.endpoint}:${key}`;
  const reqHash = canonicalHash(params.payloadForHash);

  const existing = await prisma.idempotencyRecord.findUnique({
    where: { idempotencyKey: scopedKey },
  });

  if (existing) {
    if (existing.requestHash !== reqHash) {
      return problemResponse({
        status: 409,
        code: "IDEMPOTENCY_KEY_CONFLICT",
        title: "Idempotency Key Conflict",
        detail: "Idempotency-Key was already used with a different request payload",
        requestId: params.requestId,
        instance: params.req.nextUrl.pathname,
      });
    }
    return jsonResponse(
      JSON.parse(existing.responseJson),
      params.requestId,
      existing.statusCode,
      { "X-Idempotent-Replay": "true" }
    );
  }

  const result = await params.execute();
  try {
    await prisma.idempotencyRecord.create({
      data: {
        idempotencyKey: scopedKey,
        endpoint: params.endpoint,
        actorId: params.actorId ?? null,
        requestHash: reqHash,
        statusCode: result.status,
        responseJson: JSON.stringify(result.body),
      },
    });
  } catch {
    // Concurrent replay race: look up winner
    const winner = await prisma.idempotencyRecord.findUnique({
      where: { idempotencyKey: scopedKey },
    });
    if (winner) {
      return jsonResponse(JSON.parse(winner.responseJson), params.requestId, winner.statusCode, {
        "X-Idempotent-Replay": "true",
      });
    }
  }

  return jsonResponse(result.body, params.requestId, result.status);
}

export function parseCursorPagination(req: NextRequest, defaultLimit = 25, maxLimit = 100): {
  cursor: string | undefined;
  limit: number;
} {
  const sp = req.nextUrl.searchParams;
  const cursor = sp.get("cursor") || undefined;
  const rawLimit = Number.parseInt(sp.get("limit") ?? String(defaultLimit), 10);
  const limit = Number.isNaN(rawLimit)
    ? defaultLimit
    : Math.min(Math.max(1, rawLimit), maxLimit);
  return { cursor, limit };
}

export function buildCursorPage<T extends { id: string }>(
  rows: T[],
  limit: number
): { items: T[]; next_cursor: string | null } {
  if (rows.length > limit) {
    const items = rows.slice(0, limit);
    return { items, next_cursor: items[items.length - 1].id };
  }
  return { items: rows, next_cursor: null };
}

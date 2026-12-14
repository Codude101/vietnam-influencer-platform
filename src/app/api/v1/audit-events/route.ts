import { NextRequest, NextResponse } from "next/server";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { processPendingOutbox, verifyAuditChain } from "@/lib/audit";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import {
  buildCursorPage,
  getRequestId,
  handleApiError,
  jsonResponse,
  parseCursorPagination,
} from "@/lib/api-helpers";

/**
 * GET /v1/audit-events — Tamper-evident hash-chained audit logs & CSV export (FR-020, NFR-08, NFR-09)
 */
export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, [
      "AUDITOR",
      "LEGAL_APPROVER",
      "FINANCE_APPROVER",
      "SYSTEM_ADMIN",
    ]);

    const sp = req.nextUrl.searchParams;
    const from = sp.get("from") ? new Date(sp.get("from")!) : undefined;
    const to = sp.get("to") ? new Date(sp.get("to")!) : undefined;
    const entityType = sp.get("entity_type") || undefined;
    const format = sp.get("format");

    if (format === "csv") {
      const rows = await prisma.auditEvent.findMany({
        where: {
          ...(entityType ? { entityType } : {}),
          ...(from || to
            ? {
                createdAt: {
                  ...(from ? { gte: from } : {}),
                  ...(to ? { lte: to } : {}),
                },
              }
            : {}),
        },
        orderBy: { sequence: "asc" },
        take: 1000,
      });

      const header = [
        "sequence",
        "timestamp_utc",
        "actor_role",
        "actor_id",
        "action",
        "entity_type",
        "entity_id",
        "correlation_id",
        "prev_entry_hash",
        "entry_hash",
        "reason",
      ].join(",");

      const lines = rows.map((r) =>
        [
          r.sequence,
          r.createdAt.toISOString(),
          r.actorRole,
          r.actorId ?? "SYSTEM",
          r.action,
          r.entityType,
          r.entityId,
          r.correlationId,
          r.prevEntryHash,
          r.entryHash,
          `"${(r.reason ?? "").replace(/"/g, '""')}"`,
        ].join(",")
      );

      return new NextResponse([header, ...lines].join("\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="audit_log_${new Date()
            .toISOString()
            .slice(0, 10)}.csv"`,
          "X-Request-Id": requestId,
        },
      });
    }

    const { cursor, limit } = parseCursorPagination(req, 30, 100);
    const [rows, verification, outboxSummary] = await Promise.all([
      prisma.auditEvent.findMany({
        where: {
          ...(entityType ? { entityType } : {}),
          ...(from || to
            ? {
                createdAt: {
                  ...(from ? { gte: from } : {}),
                  ...(to ? { lte: to } : {}),
                },
              }
            : {}),
        },
        orderBy: { sequence: "desc" },
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
      verifyAuditChain(),
      prisma.outboxEvent.groupBy({
        by: ["status"],
        _count: { id: true },
      }),
    ]);

    const page = buildCursorPage(rows, limit);
    return jsonResponse(
      {
        integrity: verification,
        outbox_summary: outboxSummary,
        items: page.items,
        next_cursor: page.next_cursor,
      },
      requestId
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, ["SYSTEM_ADMIN", "AUDITOR"]);
    const dispatched = await processPendingOutbox(100);
    const integrity = await verifyAuditChain();
    return jsonResponse({ dispatched, integrity }, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

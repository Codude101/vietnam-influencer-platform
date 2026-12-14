import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./db";
import { canonicalHash, sha256Hex } from "./crypto";

type DbClient = Prisma.TransactionClient | PrismaClient;

export interface AuditInput {
  actorId?: string | null;
  actorRole?: string;
  action: string;
  entityType: string;
  entityId: string;
  correlationId: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  evidenceUri?: string | null;
  metadata?: Record<string, unknown>;
}

export function computeAuditHash(params: {
  sequence: number;
  prevEntryHash: string;
  actorId: string | null;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  correlationId: string;
  beforeHash: string | null;
  afterHash: string | null;
  createdAtIso: string;
}): string {
  const payload = [
    params.sequence,
    params.prevEntryHash,
    params.actorId ?? "",
    params.actorRole,
    params.action,
    params.entityType,
    params.entityId,
    params.correlationId,
    params.beforeHash ?? "",
    params.afterHash ?? "",
    params.createdAtIso,
  ].join("|");
  return sha256Hex(payload);
}

// Serialize audit chain writes within process so concurrent requests never collide on prevEntryHash
let auditChainTail: Promise<unknown> = Promise.resolve();

export async function appendAuditEvent(
  input: AuditInput,
  tx?: DbClient
): Promise<{ id: string; entryHash: string }> {
  const writeOne = async (client: DbClient) => {
    const latest = await client.auditEvent.findFirst({
      orderBy: [{ sequence: "desc" }, { createdAt: "desc" }],
      select: { sequence: true, entryHash: true },
    });
    const sequence = (latest?.sequence ?? 0) + 1;
    const prevEntryHash = latest?.entryHash ?? "GENESIS";
    const beforeHash = input.before !== undefined ? canonicalHash(input.before) : null;
    const afterHash = input.after !== undefined ? canonicalHash(input.after) : null;
    const now = new Date();
    const createdAtIso = now.toISOString();
    const actorId = input.actorId ?? null;
    const actorRole = input.actorRole ?? "SYSTEM";

    const entryHash = computeAuditHash({
      sequence,
      prevEntryHash,
      actorId,
      actorRole,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      correlationId: input.correlationId,
      beforeHash,
      afterHash,
      createdAtIso,
    });

    const created = await client.auditEvent.create({
      data: {
        sequence,
        actorId,
        actorRole,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        correlationId: input.correlationId,
        beforeHash,
        afterHash,
        prevEntryHash,
        entryHash,
        reason: input.reason ?? null,
        evidenceUri: input.evidenceUri ?? null,
        metadataJson: input.metadata ? JSON.stringify(input.metadata) : null,
        createdAt: now,
      },
      select: { id: true, entryHash: true },
    });
    return created;
  };

  if (tx) {
    return writeOne(tx);
  }

  const next = auditChainTail.then(() => writeOne(prisma));
  auditChainTail = next.catch(() => undefined);
  return next;
}

export async function verifyAuditChain(): Promise<{
  valid: boolean;
  checkedCount: number;
  brokenAtSequence?: number;
  latestHash: string;
}> {
  const rows = await prisma.auditEvent.findMany({
    orderBy: { sequence: "asc" },
  });

  let expectedPrev = "GENESIS";
  for (const row of rows) {
    if (row.prevEntryHash !== expectedPrev) {
      return {
        valid: false,
        checkedCount: rows.length,
        brokenAtSequence: row.sequence,
        latestHash: rows[rows.length - 1]?.entryHash ?? "GENESIS",
      };
    }
    const recomputed = computeAuditHash({
      sequence: row.sequence,
      prevEntryHash: row.prevEntryHash,
      actorId: row.actorId,
      actorRole: row.actorRole,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      correlationId: row.correlationId,
      beforeHash: row.beforeHash,
      afterHash: row.afterHash,
      createdAtIso: row.createdAt.toISOString(),
    });
    if (recomputed !== row.entryHash) {
      return {
        valid: false,
        checkedCount: rows.length,
        brokenAtSequence: row.sequence,
        latestHash: rows[rows.length - 1]?.entryHash ?? "GENESIS",
      };
    }
    expectedPrev = row.entryHash;
  }

  return {
    valid: true,
    checkedCount: rows.length,
    latestHash: expectedPrev,
  };
}

export type DomainEventType =
  | "influencer.approved"
  | "order.paid"
  | "order.refunded"
  | "attribution.resolved"
  | "commission.accrued"
  | "commission.reversed"
  | "campaign.activated"
  | "payout.settled"
  | "compliance.blocked";

export async function recordOutboxEvent(
  params: {
    eventType: DomainEventType;
    aggregateType: string;
    aggregateId: string;
    correlationId: string;
    payload: Record<string, unknown>;
  },
  tx: DbClient = prisma
): Promise<void> {
  await tx.outboxEvent.create({
    data: {
      eventType: params.eventType,
      aggregateType: params.aggregateType,
      aggregateId: params.aggregateId,
      correlationId: params.correlationId,
      payloadJson: JSON.stringify(params.payload),
      status: "PENDING",
    },
  });
}

export async function processPendingOutbox(limit = 50): Promise<{
  published: number;
  dlq: number;
}> {
  const pending = await prisma.outboxEvent.findMany({
    where: { status: { in: ["PENDING", "FAILED"] } },
    orderBy: { createdAt: "asc" },
    take: limit,
  });

  let published = 0;
  let dlq = 0;

  for (const evt of pending) {
    try {
      JSON.parse(evt.payloadJson);
      await prisma.outboxEvent.update({
        where: { id: evt.id },
        data: {
          status: "PUBLISHED",
          attempts: evt.attempts + 1,
          processedAt: new Date(),
        },
      });
      published += 1;
    } catch (err) {
      const nextAttempts = evt.attempts + 1;
      const toDlq = nextAttempts >= 3;
      await prisma.outboxEvent.update({
        where: { id: evt.id },
        data: {
          status: toDlq ? "DLQ" : "FAILED",
          attempts: nextAttempts,
          lastError: err instanceof Error ? err.message : "Dispatch failed",
        },
      });
      if (toDlq) dlq += 1;
    }
  }

  return { published, dlq };
}

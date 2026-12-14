import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { sha256Hex } from "@/lib/crypto";
import { appendAuditEvent } from "@/lib/audit";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import { dec } from "@/lib/decimal";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req, { optional: true });
    const isInfluencerOrAnon = !actor || actor.role === "INFLUENCER";

    const products = await prisma.product.findMany({
      orderBy: { sku: "asc" },
      include: {
        claims: isInfluencerOrAnon
          ? {
              where: {
                approvalStatus: "APPROVED",
                publicationStatus: "PUBLISHED",
              },
              orderBy: { createdAt: "desc" },
            }
          : { orderBy: { createdAt: "desc" } },
      },
    });

    return jsonResponse({ items: products }, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

const mutationSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("UPDATE_SKU_GATE"),
    sku: z.string().min(2),
    legal_classification: z
      .enum([
        "SUPPLEMENTED_FOOD",
        "HEALTH_PROTECTION_FOOD",
        "MEDICAL_NUTRITION",
        "UNVERIFIED",
      ])
      .optional(),
    declaration_doc_id: z.string().optional(),
    authorization_status: z
      .enum(["APPROVED", "PENDING", "EXPIRED", "SUSPENDED"])
      .optional(),
    commercial_active: z.boolean().optional(),
    approved_until: z.string().datetime().nullable().optional(),
    reason: z.string().optional(),
  }),
  z.object({
    action: z.literal("CREATE_CLAIM"),
    sku: z.string().min(2),
    claim_code: z.string().min(3),
    approved_text_vi: z.string().min(5),
    approved_text_en: z.string().optional(),
    material_type: z.enum(["CLAIM", "CAPTION", "BANNER", "SCRIPT"]).default("CLAIM"),
    creative_version: z.string().default("1.0"),
    approve_immediately: z.boolean().default(false),
    expires_at: z.string().datetime().optional(),
  }),
  z.object({
    action: z.literal("APPROVE_CLAIM"),
    claim_code: z.string().min(3),
    approval_status: z.enum(["APPROVED", "EXPIRED", "REVOKED"]),
    publication_status: z.enum(["PUBLISHED", "UNPUBLISHED", "BLOCKED"]),
    reason: z.string().optional(),
  }),
]);

export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    const body = mutationSchema.parse(await req.json());

    if (body.action === "UPDATE_SKU_GATE") {
      requireRoles(actor!, ["LEGAL_APPROVER", "SYSTEM_ADMIN"], {
        requireMfaForPrivileged: true,
      });
      const before = await prisma.product.findUnique({ where: { sku: body.sku } });
      if (!before) {
        throw new DomainError(404, "SKU_NOT_FOUND", "SKU Not Found", `SKU ${body.sku} does not exist`);
      }

      const updated = await prisma.product.update({
        where: { sku: body.sku },
        data: {
          ...(body.legal_classification
            ? { legalClassification: body.legal_classification }
            : {}),
          ...(body.declaration_doc_id !== undefined
            ? {
                declarationDocId: body.declaration_doc_id,
                evidenceChecksum: sha256Hex(body.declaration_doc_id),
              }
            : {}),
          ...(body.authorization_status
            ? {
                authorizationStatus: body.authorization_status,
                approvingOfficerId:
                  body.authorization_status === "APPROVED" ? actor!.userId : before.approvingOfficerId,
                approvedFrom:
                  body.authorization_status === "APPROVED"
                    ? before.approvedFrom ?? new Date()
                    : before.approvedFrom,
              }
            : {}),
          ...(body.commercial_active !== undefined
            ? { commercialActive: body.commercial_active }
            : {}),
          ...(body.approved_until !== undefined
            ? { approvedUntil: body.approved_until ? new Date(body.approved_until) : null }
            : {}),
        },
      });

      await appendAuditEvent({
        actorId: actor!.userId,
        actorRole: actor!.role,
        action: "PRODUCT_REGULATORY_UPDATED",
        entityType: "Product",
        entityId: updated.id,
        correlationId: requestId,
        before,
        after: updated,
        reason: body.reason ?? null,
      });

      return jsonResponse(updated, requestId);
    }

    if (body.action === "CREATE_CLAIM") {
      requireRoles(actor!, ["COMMERCIAL_ADMIN", "LEGAL_APPROVER", "SYSTEM_ADMIN"]);
      const product = await prisma.product.findUnique({ where: { sku: body.sku } });
      if (!product) {
        throw new DomainError(404, "SKU_NOT_FOUND", "SKU Not Found", `SKU ${body.sku} does not exist`);
      }
      const canApprove =
        body.approve_immediately && actor!.role === "LEGAL_APPROVER" && actor!.mfaVerified;

      const claim = await prisma.approvedClaim.create({
        data: {
          productId: product.id,
          claimCode: body.claim_code.toUpperCase(),
          language: "vi",
          approvedText: body.approved_text_vi,
          approvedTextEn: body.approved_text_en ?? null,
          materialType: body.material_type,
          creativeVersion: body.creative_version,
          approvalStatus: canApprove ? "APPROVED" : "DRAFT",
          publicationStatus: canApprove ? "PUBLISHED" : "UNPUBLISHED",
          approvedById: canApprove ? actor!.userId : null,
          expiresAt: body.expires_at ? new Date(body.expires_at) : null,
          evidenceChecksum: sha256Hex(`${body.claim_code}:${body.approved_text_vi}`),
        },
      });

      await appendAuditEvent({
        actorId: actor!.userId,
        actorRole: actor!.role,
        action: "CLAIM_CREATED",
        entityType: "ApprovedClaim",
        entityId: claim.id,
        correlationId: requestId,
        after: claim,
      });

      return jsonResponse({ ...claim, unitPriceVnd: dec(product.unitPriceVnd).toFixed(0) }, requestId, 201);
    }

    // APPROVE_CLAIM
    requireRoles(actor!, ["LEGAL_APPROVER"], { requireMfaForPrivileged: true });
    const existingClaim = await prisma.approvedClaim.findUnique({
      where: { claimCode: body.claim_code.toUpperCase() },
    });
    if (!existingClaim) {
      throw new DomainError(404, "CLAIM_NOT_FOUND", "Claim Not Found", `Claim ${body.claim_code} not found`);
    }

    const updatedClaim = await prisma.approvedClaim.update({
      where: { id: existingClaim.id },
      data: {
        approvalStatus: body.approval_status,
        publicationStatus: body.publication_status,
        approvedById: actor!.userId,
      },
    });

    await appendAuditEvent({
      actorId: actor!.userId,
      actorRole: actor!.role,
      action: "CLAIM_APPROVAL_UPDATED",
      entityType: "ApprovedClaim",
      entityId: updatedClaim.id,
      correlationId: requestId,
      before: existingClaim,
      after: updatedClaim,
      reason: body.reason ?? null,
    });

    return jsonResponse(updatedClaim, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

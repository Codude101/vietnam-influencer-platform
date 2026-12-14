import { NextRequest } from "next/server";
import { z } from "zod";
import QRCode from "qrcode";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { appendAuditEvent, recordOutboxEvent } from "@/lib/audit";
import {
  assertCanAccessInfluencer,
  authenticateRequest,
  maskPiiForRole,
  requireRoles,
} from "@/lib/auth";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    const { id } = await context.params;

    const inf = await prisma.influencer.findUnique({
      where: { id },
      include: {
        user: { select: { email: true, phone: true, fullName: true, locale: true } },
        contracts: { orderBy: { createdAt: "desc" } },
        credentials: { orderBy: { createdAt: "desc" } },
      },
    });

    if (!inf) {
      throw new DomainError(404, "INFLUENCER_NOT_FOUND", "Influencer Not Found", "Influencer record does not exist");
    }

    // Strict resource-level check (AT-11)
    assertCanAccessInfluencer(actor!, inf.id, inf.region);

    const masked = maskPiiForRole(
      {
        email: inf.user.email,
        phone: inf.user.phone,
        taxCode: inf.taxCode,
        bankAccountMasked: inf.bankAccountMasked,
      },
      actor!.role
    );

    const shareUrl = `https://shop.vn-sportsnutrition.vn/?ref=${inf.referralCode}`;
    const qrDataUrl = await QRCode.toDataURL(shareUrl, { margin: 1, width: 220 });

    return jsonResponse(
      {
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
        share_url: shareUrl,
        qr_code_data_url: qrDataUrl,
        contracts: inf.contracts,
        credentials: inf.credentials,
      },
      requestId
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

const patchInfluencerSchema = z.object({
  eligibility_status: z
    .enum(["PENDING", "ELIGIBLE", "RESTRICTED", "SUSPENDED", "TERMINATED"])
    .optional(),
  ranking_opt_in: z.boolean().optional(),
  public_alias: z.string().min(2).optional(),
  training_completed: z.boolean().optional(),
  terminate_contract_reason: z.string().optional(),
});

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    const { id } = await context.params;
    const body = patchInfluencerSchema.parse(await req.json());

    const inf = await prisma.influencer.findUnique({ where: { id } });
    if (!inf) {
      throw new DomainError(404, "INFLUENCER_NOT_FOUND", "Influencer Not Found", "Influencer does not exist");
    }

    if (body.eligibility_status || body.terminate_contract_reason) {
      requireRoles(actor!, ["LEGAL_APPROVER", "SYSTEM_ADMIN", "COMMERCIAL_ADMIN"], {
        requireMfaForPrivileged: true,
      });
    } else {
      assertCanAccessInfluencer(actor!, inf.id, inf.region);
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (body.terminate_contract_reason) {
        await tx.participantContract.updateMany({
          where: { influencerId: inf.id, status: "ACTIVE" },
          data: {
            status: "TERMINATED",
            terminatedAt: new Date(),
            terminationReason: body.terminate_contract_reason,
          },
        });
      }

      const nextInf = await tx.influencer.update({
        where: { id: inf.id },
        data: {
          ...(body.eligibility_status ? { eligibilityStatus: body.eligibility_status } : {}),
          ...(body.terminate_contract_reason ? { eligibilityStatus: "TERMINATED" } : {}),
          ...(body.ranking_opt_in !== undefined ? { rankingOptIn: body.ranking_opt_in } : {}),
          ...(body.public_alias ? { publicAlias: body.public_alias } : {}),
          ...(body.training_completed !== undefined
            ? { trainingCompleted: body.training_completed }
            : {}),
        },
      });

      if (body.eligibility_status === "ELIGIBLE" && inf.eligibilityStatus !== "ELIGIBLE") {
        await recordOutboxEvent(
          {
            eventType: "influencer.approved",
            aggregateType: "Influencer",
            aggregateId: inf.id,
            correlationId: requestId,
            payload: { influencerId: inf.id, referralCode: inf.referralCode },
          },
          tx
        );
      }

      await appendAuditEvent(
        {
          actorId: actor!.userId,
          actorRole: actor!.role,
          action: "INFLUENCER_UPDATED",
          entityType: "Influencer",
          entityId: inf.id,
          correlationId: requestId,
          before: inf,
          after: nextInf,
          reason: body.terminate_contract_reason ?? null,
        },
        tx
      );

      return nextInf;
    });

    return jsonResponse(updated, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

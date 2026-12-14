import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { appendAuditEvent } from "@/lib/audit";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import { dec } from "@/lib/decimal";
import {
  getRequestId,
  handleApiError,
  jsonResponse,
  withIdempotency,
} from "@/lib/api-helpers";

export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    const where =
      actor!.role === "INFLUENCER" ? { approvalState: "ACTIVE" } : {};

    const campaigns = await prisma.campaign.findMany({
      where,
      orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
    });
    return jsonResponse({ items: campaigns }, requestId);
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

const createCampaignSchema = z.object({
  campaign_code: z.string().min(3),
  name_vi: z.string().min(3),
  name_en: z.string().min(3),
  description_vi: z.string().optional(),
  description_en: z.string().optional(),
  start_at: z.string().datetime(),
  end_at: z.string().datetime(),
  product_skus_csv: z.string().default("*"),
  target_categories_csv: z.string().default("*"),
  target_regions_csv: z.string().default("*"),
  min_net_sales_threshold_vnd: z.union([z.number(), z.string()]).default(0),
  min_orders_threshold: z.number().int().min(0).default(0),
  bonus_type: z.enum(["PERCENTAGE", "FIXED_VND"]).default("PERCENTAGE"),
  bonus_value: z.union([z.number(), z.string()]),
  budget_total_vnd: z.union([z.number(), z.string()]),
  per_order_cap_vnd: z.union([z.number(), z.string()]).optional().nullable(),
  per_influencer_cap_vnd: z.union([z.number(), z.string()]).optional().nullable(),
  hard_aggregate_cap_pct: z.union([z.number(), z.string()]).default(25),
  stacking_group: z.string().default("DEFAULT"),
  is_exclusive: z.boolean().default(false),
  priority: z.number().int().default(10),
});

/**
 * POST /v1/campaigns — Drafts a no-code campaign in DRAFT state (FR-011, FR-012)
 */
export async function POST(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);
    requireRoles(actor!, ["COMMERCIAL_ADMIN", "SYSTEM_ADMIN"], {
      requireMfaForPrivileged: true,
    });

    const body = createCampaignSchema.parse(await req.json());

    return await withIdempotency({
      req,
      endpoint: "POST:/v1/campaigns",
      actorId: actor!.userId,
      payloadForHash: body,
      requestId,
      execute: async () => {
        const latest = await prisma.campaign.findFirst({
          where: { campaignCode: body.campaign_code.toUpperCase() },
          orderBy: { version: "desc" },
        });
        const nextVersion = (latest?.version ?? 0) + 1;

        const created = await prisma.campaign.create({
          data: {
            campaignCode: body.campaign_code.toUpperCase(),
            version: nextVersion,
            nameVi: body.name_vi,
            nameEn: body.name_en,
            descriptionVi: body.description_vi ?? null,
            descriptionEn: body.description_en ?? null,
            country: "VN",
            startAt: new Date(body.start_at),
            endAt: new Date(body.end_at),
            productSkusCsv: body.product_skus_csv,
            targetCategoriesCsv: body.target_categories_csv,
            targetRegionsCsv: body.target_regions_csv,
            minNetSalesThresholdVnd: dec(body.min_net_sales_threshold_vnd),
            minOrdersThreshold: body.min_orders_threshold,
            bonusType: body.bonus_type,
            bonusValue: dec(body.bonus_value),
            budgetTotalVnd: dec(body.budget_total_vnd),
            perOrderCapVnd:
              body.per_order_cap_vnd !== undefined && body.per_order_cap_vnd !== null
                ? dec(body.per_order_cap_vnd)
                : null,
            perInfluencerCapVnd:
              body.per_influencer_cap_vnd !== undefined &&
              body.per_influencer_cap_vnd !== null
                ? dec(body.per_influencer_cap_vnd)
                : null,
            hardAggregateCapPct: dec(body.hard_aggregate_cap_pct),
            stackingGroup: body.stacking_group.toUpperCase(),
            isExclusive: body.is_exclusive,
            priority: body.priority,
            approvalState: "DRAFT",
            createdById: actor!.userId,
          },
        });

        await appendAuditEvent({
          actorId: actor!.userId,
          actorRole: actor!.role,
          action: "CAMPAIGN_DRAFT_CREATED",
          entityType: "Campaign",
          entityId: created.id,
          correlationId: requestId,
          after: created,
        });

        return { status: 201, body: created };
      },
    });
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

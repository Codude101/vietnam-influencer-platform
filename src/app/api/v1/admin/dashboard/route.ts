import { NextRequest } from "next/server";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { authenticateRequest, requireRoles } from "@/lib/auth";
import { dec, roundMoney, ZERO } from "@/lib/decimal";
import { computeFinanceReconciliation } from "@/lib/engine/commission-engine";
import {
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

/**
 * GET /v1/admin/dashboard — Normative Central Analytics & Finance Reconciliation Dashboard
 * (FR-016, FR-017, Section 8, AT-13)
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
      "REGIONAL_MANAGER",
      "SYSTEM_ADMIN",
      "AUDITOR",
    ]);

    const regionScope =
      actor!.role === "REGIONAL_MANAGER" && actor!.managedRegion
        ? actor!.managedRegion
        : req.nextUrl.searchParams.get("region") || null;

    const [influencers, orders, products, campaigns, openExceptionsCount, reconciliation] =
      await Promise.all([
        prisma.influencer.findMany({
          where: regionScope ? { region: regionScope } : {},
          select: {
            id: true,
            referralCode: true,
            publicAlias: true,
            rankingOptIn: true,
            category: true,
            region: true,
            eligibilityStatus: true,
            createdAt: true,
          },
        }),
        prisma.order.findMany({
          where: regionScope
            ? { attributions: { some: { influencer: { region: regionScope } } } }
            : {},
          include: {
            items: true,
            commissions: true,
            attributions: {
              include: {
                influencer: {
                  select: {
                    id: true,
                    referralCode: true,
                    publicAlias: true,
                    rankingOptIn: true,
                    region: true,
                    category: true,
                  },
                },
              },
            },
          },
        }),
        prisma.product.findMany(),
        prisma.campaign.findMany({ orderBy: { createdAt: "desc" } }),
        prisma.complianceException.count({ where: { status: "OPEN" } }),
        computeFinanceReconciliation("VND"),
      ]);

    const productCogsMap = new Map<string, ReturnType<typeof dec>>();
    for (const p of products) {
      productCogsMap.set(p.sku, dec(p.cogsVnd));
    }

    let grossSales = ZERO;
    let eligibleNetSales = ZERO;
    let totalCogs = ZERO;
    let netIncentives = ZERO;
    let repeatOrderCount = 0;
    let activeOrderCount = 0;

    const activeInfluencerIds = new Set<string>();
    const byRegion = new Map<string, { sales: ReturnType<typeof dec>; incentives: ReturnType<typeof dec>; orders: number }>();
    const byCategory = new Map<string, { sales: ReturnType<typeof dec>; incentives: ReturnType<typeof dec>; influencers: number }>();
    const perfByInfluencer = new Map<
      string,
      {
        referralCode: string;
        displayName: string;
        region: string;
        category: string;
        netSales: ReturnType<typeof dec>;
        orders: number;
      }
    >();

    for (const inf of influencers) {
      const catRec = byCategory.get(inf.category) ?? {
        sales: ZERO,
        incentives: ZERO,
        influencers: 0,
      };
      catRec.influencers += 1;
      byCategory.set(inf.category, catRec);
    }

    for (const ord of orders) {
      grossSales = grossSales.plus(dec(ord.grossItemsAmount));
      eligibleNetSales = eligibleNetSales.plus(dec(ord.eligibleNetAmount));
      const ordComm = ord.commissions.reduce(
        (acc, c) => acc.plus(dec(c.signedAmount)),
        ZERO
      );
      netIncentives = netIncentives.plus(ordComm);

      if (ord.status !== "REFUNDED") {
        activeOrderCount += 1;
        if (ord.isRepeatCustomer) repeatOrderCount += 1;
        for (const item of ord.items) {
          const unitCogs = productCogsMap.get(item.sku) ?? ZERO;
          totalCogs = totalCogs.plus(unitCogs.mul(item.quantity));
        }
      }

      for (const attr of ord.attributions) {
        activeInfluencerIds.add(attr.influencer.id);
        const shareSales = dec(ord.eligibleNetAmount).mul(dec(attr.allocationShare));
        const shareComm = ordComm.mul(dec(attr.allocationShare));

        const regRec = byRegion.get(attr.influencer.region) ?? {
          sales: ZERO,
          incentives: ZERO,
          orders: 0,
        };
        regRec.sales = regRec.sales.plus(shareSales);
        regRec.incentives = regRec.incentives.plus(shareComm);
        regRec.orders += 1;
        byRegion.set(attr.influencer.region, regRec);

        const catRec = byCategory.get(attr.influencer.category) ?? {
          sales: ZERO,
          incentives: ZERO,
          influencers: 0,
        };
        catRec.sales = catRec.sales.plus(shareSales);
        catRec.incentives = catRec.incentives.plus(shareComm);
        byCategory.set(attr.influencer.category, catRec);

        if (ord.status !== "REFUNDED") {
          const perf = perfByInfluencer.get(attr.influencer.id) ?? {
            referralCode: attr.influencer.referralCode,
            displayName: attr.influencer.rankingOptIn
              ? attr.influencer.publicAlias
              : `Alias-${attr.influencer.referralCode}`,
            region: attr.influencer.region,
            category: attr.influencer.category,
            netSales: ZERO,
            orders: 0,
          };
          perf.netSales = perf.netSales.plus(shareSales);
          perf.orders += 1;
          perfByInfluencer.set(attr.influencer.id, perf);
        }
      }
    }

    const marginAfterIncentives = eligibleNetSales.minus(totalCogs).minus(netIncentives);
    const commissionToSalesPct = eligibleNetSales.gt(ZERO)
      ? Number(netIncentives.div(eligibleNetSales).mul(100).toFixed(2))
      : 0;
    const marginPct = eligibleNetSales.gt(ZERO)
      ? Number(marginAfterIncentives.div(eligibleNetSales).mul(100).toFixed(2))
      : 0;
    const repeatRatePct =
      activeOrderCount > 0
        ? Number(((repeatOrderCount / activeOrderCount) * 100).toFixed(1))
        : 0;

    // Campaign ROI summary
    const campaignAnalytics = await Promise.all(
      campaigns.map(async (c) => {
        const agg = await prisma.commissionEntry.aggregate({
          where: { campaignId: c.id },
          _sum: { signedAmount: true, eligibleBaseAmount: true },
        });
        const bonusSpend = dec(agg._sum.signedAmount ?? 0);
        const attributedSales = dec(agg._sum.eligibleBaseAmount ?? 0);
        const roiMultiple = bonusSpend.gt(ZERO)
          ? Number(attributedSales.div(bonusSpend).toFixed(2))
          : null;
        return {
          id: c.id,
          campaign_code: c.campaignCode,
          name_vi: c.nameVi,
          name_en: c.nameEn,
          approval_state: c.approvalState,
          stacking_group: c.stackingGroup,
          is_exclusive: c.isExclusive,
          priority: c.priority,
          budget_total_vnd: roundMoney(c.budgetTotalVnd).toFixed(0),
          budget_reserved_vnd: roundMoney(c.budgetReservedVnd).toFixed(0),
          attributed_sales_vnd: roundMoney(attributedSales).toFixed(0),
          roi_sales_to_bonus: roiMultiple,
        };
      })
    );

    const topPerformers = Array.from(perfByInfluencer.values())
      .sort((a, b) => Number(b.netSales.minus(a.netSales).toFixed(0)))
      .slice(0, 10)
      .map((p, i) => ({
        rank: i + 1,
        referral_code: p.referralCode,
        display_name: p.displayName,
        region: p.region,
        category: p.category,
        verified_net_sales_vnd: roundMoney(p.netSales).toFixed(0),
        verified_orders: p.orders,
      }));

    return jsonResponse(
      {
        refreshed_at: new Date().toISOString(),
        region_scope: regionScope ?? "ALL_VN",
        kpis: {
          currency: "VND",
          registered_influencers: influencers.length,
          eligible_influencers: influencers.filter((i) => i.eligibilityStatus === "ELIGIBLE").length,
          active_selling_influencers: activeInfluencerIds.size,
          gross_sales_vnd: roundMoney(grossSales).toFixed(0),
          eligible_net_sales_vnd: roundMoney(eligibleNetSales).toFixed(0),
          net_incentives_vnd: roundMoney(netIncentives).toFixed(0),
          commission_to_sales_pct: commissionToSalesPct,
          margin_after_incentives_vnd: roundMoney(marginAfterIncentives).toFixed(0),
          margin_after_incentives_pct: marginPct,
          verified_orders: activeOrderCount,
          repeat_customer_rate_pct: repeatRatePct,
          open_compliance_exceptions: openExceptionsCount,
        },
        by_region: Array.from(byRegion.entries()).map(([region, v]) => ({
          region,
          eligible_net_sales_vnd: roundMoney(v.sales).toFixed(0),
          incentives_vnd: roundMoney(v.incentives).toFixed(0),
          orders: v.orders,
        })),
        by_category: Array.from(byCategory.entries()).map(([category, v]) => ({
          category,
          influencers: v.influencers,
          eligible_net_sales_vnd: roundMoney(v.sales).toFixed(0),
          incentives_vnd: roundMoney(v.incentives).toFixed(0),
        })),
        campaigns: campaignAnalytics,
        top_performers: topPerformers,
        // Regional Manager does not see personal payout details (SRS Section 3)
        finance_reconciliation:
          actor!.role === "REGIONAL_MANAGER" ? null : reconciliation,
      },
      requestId
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

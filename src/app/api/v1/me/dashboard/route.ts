import { NextRequest } from "next/server";
import QRCode from "qrcode";
import { prisma, ensureDbPragmas } from "@/lib/db";
import { assertCanAccessInfluencer, authenticateRequest } from "@/lib/auth";
import { dec, maxDec, roundMoney, ZERO } from "@/lib/decimal";
import {
  DomainError,
  getRequestId,
  handleApiError,
  jsonResponse,
} from "@/lib/api-helpers";

/**
 * GET /v1/me/dashboard — Normative Scoped Influencer Dashboard (FR-015, FR-017, Section 8, AT-11)
 * - Enforces strict resource ownership: an Influencer CANNOT pass influencer_id for someone else!
 * - Supports date range (`from`, `to`) and `sku` filtering.
 * - Ranking privacy: displays opt-in aliases only, NEVER exposes other participants' earnings or customer PII.
 */
export async function GET(req: NextRequest) {
  const requestId = getRequestId(req);
  try {
    await ensureDbPragmas();
    const actor = await authenticateRequest(req);

    const requestedInfId = req.nextUrl.searchParams.get("influencer_id");
    const targetInfluencerId = requestedInfId ?? actor!.influencerId;

    if (!targetInfluencerId) {
      throw new DomainError(
        400,
        "INFLUENCER_SCOPE_REQUIRED",
        "Influencer Scope Required",
        "Authenticated user does not have an influencer profile; pass influencer_id if admin"
      );
    }

    const influencer = await prisma.influencer.findUnique({
      where: { id: targetInfluencerId },
      include: {
        user: {
          select: {
            fullName: true,
            email: true,
            locale: true,
            notifCampaignOptIn: true,
            notifMilestoneOptIn: true,
            notifCommissionOptIn: true,
          },
        },
        contracts: { where: { status: "ACTIVE" }, take: 1 },
        credentials: true,
      },
    });

    if (!influencer) {
      throw new DomainError(404, "INFLUENCER_NOT_FOUND", "Influencer Not Found", "Influencer not found");
    }

    // Critical AT-11 privacy check: User A (INFLUENCER) trying to read User B's dashboard -> 403!
    assertCanAccessInfluencer(actor!, influencer.id, influencer.region);

    const sp = req.nextUrl.searchParams;
    const fromDate = sp.get("from") ? new Date(sp.get("from")!) : null;
    const toDate = sp.get("to") ? new Date(sp.get("to")!) : null;
    const skuFilter = sp.get("sku")?.toUpperCase() || null;

    const attributions = await prisma.attribution.findMany({
      where: {
        influencerId: influencer.id,
        order: {
          ...(fromDate || toDate
            ? {
                paidAt: {
                  ...(fromDate ? { gte: fromDate } : {}),
                  ...(toDate ? { lte: toDate } : {}),
                },
              }
            : {}),
          ...(skuFilter ? { items: { some: { sku: skuFilter } } } : {}),
        },
      },
      include: {
        order: {
          include: { items: true },
        },
      },
    });

    let ownEligibleNetSales = ZERO;
    let verifiedOrderCount = 0;
    const uniqueCustomers = new Set<string>();
    const repeatCustomers = new Set<string>();

    for (const attr of attributions) {
      if (attr.order.status === "REFUNDED") continue;
      verifiedOrderCount += 1;
      uniqueCustomers.add(attr.order.customerHash);
      if (attr.order.isRepeatCustomer) {
        repeatCustomers.add(attr.order.customerHash);
      }

      if (skuFilter) {
        const skuNet = attr.order.items
          .filter((i) => i.sku.toUpperCase() === skuFilter)
          .reduce((acc, i) => acc.plus(dec(i.eligibleNetAmount)), ZERO);
        ownEligibleNetSales = ownEligibleNetSales.plus(
          skuNet.mul(dec(attr.allocationShare))
        );
      } else {
        ownEligibleNetSales = ownEligibleNetSales.plus(
          dec(attr.order.eligibleNetAmount).mul(dec(attr.allocationShare))
        );
      }
    }

    const commissions = await prisma.commissionEntry.findMany({
      where: {
        beneficiaryInfluencerId: influencer.id,
        ...(fromDate || toDate
          ? {
              createdAt: {
                ...(fromDate ? { gte: fromDate } : {}),
                ...(toDate ? { lte: toDate } : {}),
              },
            }
          : {}),
        ...(skuFilter
          ? { order: { items: { some: { sku: skuFilter } } } }
          : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        order: { select: { externalOrderId: true, status: true, paidAt: true } },
      },
    });

    const latestWallet = await prisma.walletEntry.findFirst({
      where: { influencerId: influencer.id },
      orderBy: { sequence: "desc" },
    });

    const settledPayoutAgg = await prisma.payoutItem.aggregate({
      where: { influencerId: influencer.id, reconciliationStatus: "SETTLED" },
      _sum: { grossAmount: true, pitWithheldAmount: true, netPayoutAmount: true },
    });

    // Active campaigns & threshold progress
    const now = new Date();
    const activeCampaigns = await prisma.campaign.findMany({
      where: {
        approvalState: "ACTIVE",
        startAt: { lte: now },
        endAt: { gte: now },
      },
      orderBy: { priority: "desc" },
    });

    const campaignProgress = activeCampaigns.map((c) => {
      const threshold = dec(c.minNetSalesThresholdVnd);
      const pct = threshold.gt(ZERO)
        ? Math.min(100, Number(ownEligibleNetSales.div(threshold).mul(100).toFixed(1)))
        : 100;
      return {
        id: c.id,
        campaign_code: c.campaignCode,
        name_vi: c.nameVi,
        name_en: c.nameEn,
        bonus_type: c.bonusType,
        bonus_value: dec(c.bonusValue).toFixed(0),
        threshold_vnd: threshold.toFixed(0),
        progress_pct: pct,
        qualified: ownEligibleNetSales.gte(threshold),
        ends_at: c.endAt.toISOString(),
      };
    });

    // Privacy-preserving Leaderboard Rank (FR-017 & Section 8: exclude reversed sales; opt-in aliases only; NEVER expose others' earnings!)
    const allEligibleInfluencers = await prisma.influencer.findMany({
      where: { eligibilityStatus: "ELIGIBLE" },
      select: {
        id: true,
        publicAlias: true,
        rankingOptIn: true,
        region: true,
        category: true,
      },
    });

    const salesByInf = await prisma.commissionEntry.groupBy({
      by: ["beneficiaryInfluencerId"],
      _sum: { signedAmount: true, eligibleBaseAmount: true },
    });
    const netMap = new Map<string, number>();
    for (const row of salesByInf) {
      const netComm = dec(row._sum.signedAmount ?? 0);
      const base = netComm.gt(ZERO) ? Number(dec(row._sum.eligibleBaseAmount ?? 0).toFixed(0)) : 0;
      netMap.set(row.beneficiaryInfluencerId, base);
    }

    const sortedRanking = allEligibleInfluencers
      .map((inf) => ({
        id: inf.id,
        display_name: inf.rankingOptIn ? inf.publicAlias : `Member #${inf.id.slice(0, 4).toUpperCase()}`,
        region: inf.region,
        category: inf.category,
        score: netMap.get(inf.id) ?? 0,
      }))
      .sort((a, b) => b.score - a.score);

    const myRankIndex = sortedRanking.findIndex((r) => r.id === influencer.id);
    const publicLeaderboard = sortedRanking.slice(0, 10).map((r, idx) => ({
      rank: idx + 1,
      display_name: r.display_name,
      region: r.region,
      category: r.category,
      is_me: r.id === influencer.id,
      // Note (Section 8): NEVER expose other participants' earnings or exact sales figures!
      tier_badge: idx === 0 ? "DIAMOND" : idx < 3 ? "GOLD" : "RISING",
    }));

    const clicks = Math.max(influencer.linkClicks, verifiedOrderCount * 8);
    const clickConversionPct =
      clicks > 0 ? Number(((verifiedOrderCount / clicks) * 100).toFixed(2)) : 0;

    const shareUrl = `https://shop.vn-sportsnutrition.vn/?ref=${influencer.referralCode}`;
    const qrDataUrl = await QRCode.toDataURL(shareUrl, { margin: 1, width: 200 });

    const heldBalance = roundMoney(maxDec(ZERO, dec(latestWallet?.heldBalanceAfter ?? 0)));
    const availBalance = roundMoney(dec(latestWallet?.availableBalanceAfter ?? 0));

    return jsonResponse(
      {
        refreshed_at: new Date().toISOString(),
        influencer: {
          id: influencer.id,
          referral_code: influencer.referralCode,
          full_name: influencer.user.fullName,
          public_alias: influencer.publicAlias,
          category: influencer.category,
          region: influencer.region,
          eligibility_status: influencer.eligibilityStatus,
          ranking_opt_in: influencer.rankingOptIn,
          active_contract_version: influencer.contracts[0]?.termsVersion ?? null,
          share_url: shareUrl,
          qr_code_data_url: qrDataUrl,
        },
        kpis: {
          currency: "VND",
          eligible_net_sales: roundMoney(ownEligibleNetSales).toFixed(0),
          verified_orders: verifiedOrderCount,
          qualified_customers: uniqueCustomers.size,
          new_customers: Math.max(0, uniqueCustomers.size - repeatCustomers.size),
          repeat_customers: repeatCustomers.size,
          link_clicks: clicks,
          click_conversion_pct: clickConversionPct,
          commission_held: heldBalance.toFixed(0),
          commission_payable: maxDec(ZERO, availBalance).toFixed(0),
          clawback_carry_balance: availBalance.lt(ZERO) ? availBalance.abs().toFixed(0) : "0",
          commission_paid_gross: roundMoney(settledPayoutAgg._sum.grossAmount ?? 0).toFixed(0),
          commission_paid_net: roundMoney(settledPayoutAgg._sum.netPayoutAmount ?? 0).toFixed(0),
          rank: myRankIndex >= 0 ? myRankIndex + 1 : null,
          total_ranked_peers: sortedRanking.length,
        },
        campaign_progress: campaignProgress,
        leaderboard: publicLeaderboard,
        statement: commissions.map((c) => ({
          id: c.id,
          order_external_id: c.order.externalOrderId,
          entry_type: c.entryType,
          direction: c.direction,
          rule_code: c.ruleCode,
          rule_version: c.ruleVersion,
          signed_amount: roundMoney(c.signedAmount).toFixed(0),
          ledger_status: c.ledgerStatus,
          hold_until: c.holdUntil?.toISOString() ?? null,
          created_at: c.createdAt.toISOString(),
          notes: c.notes,
        })),
      },
      requestId
    );
  } catch (err) {
    return handleApiError(err, req, requestId);
  }
}

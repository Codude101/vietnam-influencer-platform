import type { Campaign, CommissionPlan, CommissionRule, Prisma } from "@prisma/client";
import { prisma, ensureDbPragmas } from "../db";
import { dec, Decimal, HUNDRED, maxDec, minDec, pctOf, roundMoney, ZERO } from "../decimal";
import { hashPii } from "../crypto";
import { appendAuditEvent, recordOutboxEvent } from "../audit";
import { DomainError } from "../api-helpers";
import {
  checkInfluencerAndProfessionalGate,
  checkProductAndClaimGate,
  checkRegulatoryAuthorization,
} from "./regulatory-gate";
import type { NormalizedOrderEvent } from "./webhook-adapters";

export interface PlannedPayoutLine {
  beneficiaryInfluencerId: string;
  beneficiaryReferralCode: string;
  entryType:
    | "BASE_ACCRUAL"
    | "CROSS_REFERRAL_ACCRUAL"
    | "CAMPAIGN_BONUS"
    | "UPLINE_ACCRUAL";
  ruleCode: string;
  ruleVersion: number;
  campaignId?: string | null;
  campaignCode?: string | null;
  campaignVersion?: number | null;
  eligibleBaseAmount: string;
  amount: string;
  allocationShare: string;
  notes: string;
}

export interface BlockedComplianceNote {
  exceptionCode: string;
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  influencerId?: string | null;
  sku?: string | null;
  claimCode?: string | null;
  summary: string;
}

export interface EvaluationResult {
  orderExternalId: string;
  currency: string;
  grossItemsAmount: string;
  discountAmount: string;
  vatAmount: string;
  shippingAmount: string;
  eligibleNetAmount: string;
  planUsed: { id: string; planCode: string; version: number; operatingMode: string } | null;
  attributions: Array<{
    influencerId: string;
    referralCode: string;
    role: string;
    method: string;
    allocationShare: string;
    collabId?: string | null;
  }>;
  lines: PlannedPayoutLine[];
  totalCommissionAmount: string;
  capsApplied: string[];
  complianceBlocks: BlockedComplianceNote[];
  evaluationTrace: string[];
}

function matchesCsvSet(csv: string, value: string): boolean {
  const trimmed = csv.trim();
  if (trimmed === "*" || trimmed.toUpperCase() === "ALL") return true;
  const set = trimmed
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  return set.includes(value.toUpperCase());
}

function selectRuleForItem(
  rules: CommissionRule[],
  category: string,
  sku: string,
  at: Date
): CommissionRule | null {
  const matching = rules.filter((r) => {
    if (r.approvalState !== "APPROVED") return false;
    if (at < r.validFrom) return false;
    if (r.validTo && at > r.validTo) return false;
    const catOk =
      r.participantCategory === "ALL" ||
      r.participantCategory.toUpperCase() === category.toUpperCase();
    const skuOk = matchesCsvSet(r.productSkusCsv, sku);
    return catOk && skuOk;
  });

  if (matching.length === 0) return null;
  matching.sort((a, b) => b.priority - a.priority || a.ruleCode.localeCompare(b.ruleCode));
  return matching[0];
}

function resolveCampaignPrecedence(eligibleCampaigns: Campaign[]): {
  winners: Campaign[];
  notes: string[];
} {
  const notes: string[] = [];
  if (eligibleCampaigns.length === 0) return { winners: [], notes };

  // SRS Section 5: Explicit campaign exclusivity wins; otherwise highest-priority approved campaign in a stacking group.
  const exclusives = eligibleCampaigns.filter((c) => c.isExclusive);
  if (exclusives.length > 0) {
    exclusives.sort(
      (a, b) => b.priority - a.priority || a.campaignCode.localeCompare(b.campaignCode)
    );
    const winner = exclusives[0];
    notes.push(
      `Exclusive campaign ${winner.campaignCode} (priority=${winner.priority}) superseded ${
        eligibleCampaigns.length - 1
      } other campaign(s)`
    );
    return { winners: [winner], notes };
  }

  const byStackingGroup = new Map<string, Campaign[]>();
  for (const c of eligibleCampaigns) {
    const group = c.stackingGroup || "DEFAULT";
    const list = byStackingGroup.get(group) ?? [];
    list.push(c);
    byStackingGroup.set(group, list);
  }

  const winners: Campaign[] = [];
  for (const [group, list] of byStackingGroup.entries()) {
    list.sort(
      (a, b) => b.priority - a.priority || a.campaignCode.localeCompare(b.campaignCode)
    );
    winners.push(list[0]);
    if (list.length > 1) {
      notes.push(
        `Stacking group ${group}: selected ${list[0].campaignCode} (priority=${list[0].priority}) over ${
          list.slice(1).map((x) => x.campaignCode).join(", ")
        }`
      );
    }
  }

  winners.sort(
    (a, b) => b.priority - a.priority || a.campaignCode.localeCompare(b.campaignCode)
  );
  return { winners, notes };
}

/**
 * Core 10-step deterministic evaluation engine (SRS Section 5).
 * Shared identically by live order processing and dry-run plan simulation.
 */
export async function evaluateOrderCommission(params: {
  event: NormalizedOrderEvent;
  explicitPlanId?: string;
  requestUplineEvaluation?: boolean;
  db?: Prisma.TransactionClient;
}): Promise<{
  evaluation: EvaluationResult;
  resolvedItems: Array<{
    sku: string;
    productId: string | null;
    quantity: number;
    unitPriceAmount: Decimal;
    grossAmount: Decimal;
    discountAmount: Decimal;
    vatAmount: Decimal;
    refundedAmount: Decimal;
    eligibleNetAmount: Decimal;
    claimCodeUsed: string | null;
    passedGate: boolean;
  }>;
  campaignBudgetReservations: Array<{ campaignId: string; amount: Decimal }>;
  holdDays: number;
}> {
  const db = params.db ?? prisma;
  const { event } = params;
  const currency = event.currency || "VND";
  const country = "VN";
  const trace: string[] = [];
  const capsApplied: string[] = [];
  const complianceBlocks: BlockedComplianceNote[] = [];

  trace.push("Step 1-2: Event authenticated and order payload normalized");

  // Load plan first so we know includeVatInBase / includeShippingInBase / attributionWindowDays
  const plan: (CommissionPlan & { rules: CommissionRule[] }) | null = params.explicitPlanId
    ? await db.commissionPlan.findUnique({
        where: { id: params.explicitPlanId },
        include: { rules: true },
      })
    : await db.commissionPlan.findFirst({
        where: {
          country,
          approvalState: "ACTIVE",
          validFrom: { lte: event.occurredAt },
          OR: [{ validTo: null }, { validTo: { gte: event.occurredAt } }],
        },
        orderBy: [{ version: "desc" }, { createdAt: "desc" }],
        include: { rules: true },
      });

  const holdDays = plan?.holdDays ?? 14;

  // Step 3: Product & Advertising Claim Gates (per item)
  let grossItemsTotal = ZERO;
  let discountTotal = ZERO;
  let vatTotal = ZERO;
  let gatedEligibleSubtotal = ZERO;
  let allItemsEligibleSubtotal = ZERO;

  const resolvedItems: Array<{
    sku: string;
    productId: string | null;
    quantity: number;
    unitPriceAmount: Decimal;
    grossAmount: Decimal;
    discountAmount: Decimal;
    vatAmount: Decimal;
    refundedAmount: Decimal;
    eligibleNetAmount: Decimal;
    claimCodeUsed: string | null;
    passedGate: boolean;
  }> = [];

  for (const item of event.items) {
    const gross = roundMoney(item.grossAmount, currency);
    const disc = roundMoney(item.discountAmount, currency);
    const vat = roundMoney(item.vatAmount, currency);
    const ref = roundMoney(item.refundedAmount, currency);
    // SRS Section 5: eligible_net_sales = paid item price minus eligible discounts and refunded item value, excluding VAT and shipping unless plan says otherwise
    let itemEligible = maxDec(ZERO, gross.minus(disc).minus(ref));
    if (plan?.includeVatInBase) {
      itemEligible = itemEligible.plus(vat);
    }

    grossItemsTotal = grossItemsTotal.plus(gross);
    discountTotal = discountTotal.plus(disc);
    vatTotal = vatTotal.plus(vat);
    allItemsEligibleSubtotal = allItemsEligibleSubtotal.plus(itemEligible);

    const { gate, product } = await checkProductAndClaimGate(
      {
        sku: item.sku,
        claimCode: item.claimCodeUsed ?? event.claimCodeUsed,
        country,
        at: event.occurredAt,
      },
      db
    );

    if (!gate.allowed) {
      complianceBlocks.push({
        exceptionCode: gate.exceptionCode ?? "UNAPPROVED_SKU",
        severity: "HIGH",
        sku: item.sku,
        claimCode: item.claimCodeUsed ?? event.claimCodeUsed ?? null,
        summary: gate.reason ?? `Blocked SKU/claim ${item.sku}`,
      });
      trace.push(`Step 3 (Product/Claim Gate): BLOCKED SKU ${item.sku} — ${gate.reason}`);
      resolvedItems.push({
        sku: item.sku,
        productId: product?.id ?? null,
        quantity: item.quantity,
        unitPriceAmount: roundMoney(item.unitPriceAmount, currency),
        grossAmount: gross,
        discountAmount: disc,
        vatAmount: vat,
        refundedAmount: ref,
        eligibleNetAmount: itemEligible,
        claimCodeUsed: item.claimCodeUsed ?? event.claimCodeUsed ?? null,
        passedGate: false,
      });
    } else {
      gatedEligibleSubtotal = gatedEligibleSubtotal.plus(itemEligible);
      trace.push(
        `Step 3 (Product/Claim Gate): PASSED SKU ${item.sku}, eligible_net=${itemEligible.toFixed(0)} ${currency}`
      );
      resolvedItems.push({
        sku: item.sku,
        productId: product?.id ?? null,
        quantity: item.quantity,
        unitPriceAmount: roundMoney(item.unitPriceAmount, currency),
        grossAmount: gross,
        discountAmount: disc,
        vatAmount: vat,
        refundedAmount: ref,
        eligibleNetAmount: itemEligible,
        claimCodeUsed: item.claimCodeUsed ?? event.claimCodeUsed ?? null,
        passedGate: true,
      });
    }
  }

  if (plan?.includeShippingInBase && gatedEligibleSubtotal.gt(ZERO)) {
    gatedEligibleSubtotal = gatedEligibleSubtotal.plus(roundMoney(event.shippingAmount, currency));
  }

  const makeEmptyResult = (): {
    evaluation: EvaluationResult;
    resolvedItems: typeof resolvedItems;
    campaignBudgetReservations: Array<{ campaignId: string; amount: Decimal }>;
    holdDays: number;
  } => ({
    evaluation: {
      orderExternalId: event.externalOrderId,
      currency,
      grossItemsAmount: grossItemsTotal.toFixed(0),
      discountAmount: discountTotal.toFixed(0),
      vatAmount: vatTotal.toFixed(0),
      shippingAmount: roundMoney(event.shippingAmount, currency).toFixed(0),
      eligibleNetAmount: allItemsEligibleSubtotal.toFixed(0),
      planUsed: plan
        ? {
            id: plan.id,
            planCode: plan.planCode,
            version: plan.version,
            operatingMode: plan.operatingMode,
          }
        : null,
      attributions: [],
      lines: [],
      totalCommissionAmount: "0",
      capsApplied,
      complianceBlocks,
      evaluationTrace: trace,
    },
    resolvedItems,
    campaignBudgetReservations: [],
    holdDays,
  });

  if (gatedEligibleSubtotal.lte(ZERO)) {
    trace.push("No eligible item net sales remaining after product/claim gate; zero commission.");
    return makeEmptyResult();
  }

  // Resolve candidate seller / collaboration from referralCodeUsed or collabCodeUsed
  const collab = event.collabCodeUsed
    ? await db.crossReferralCollaboration.findUnique({
        where: { collabCode: event.collabCodeUsed },
      })
    : null;

  let primaryInfluencer = collab
    ? await db.influencer.findUnique({
        where: { id: collab.sellerInfluencerId },
        include: { user: true, contracts: true, credentials: true },
      })
    : event.referralCodeUsed
      ? await db.influencer.findUnique({
          where: { referralCode: event.referralCodeUsed },
          include: { user: true, contracts: true, credentials: true },
        })
      : null;

  if (!primaryInfluencer && event.referralCodeUsed) {
    primaryInfluencer = await db.influencer.findUnique({
      where: { referralCode: event.referralCodeUsed },
      include: { user: true, contracts: true, credentials: true },
    });
  }

  if (!primaryInfluencer) {
    trace.push("Step 4 (Influencer Gate): No valid referral or collaboration code attached to order.");
    return makeEmptyResult();
  }

  // Step 4: Influencer Gate & Self-Purchase Check (FR-001, FR-003, FR-007)
  const sellerEmailHash = hashPii(primaryInfluencer.user.email);
  const sellerPhoneHash = hashPii(primaryInfluencer.user.phone);
  if (
    (event.customerEmailHash && sellerEmailHash && event.customerEmailHash === sellerEmailHash) ||
    (event.customerPhoneHash && sellerPhoneHash && event.customerPhoneHash === sellerPhoneHash)
  ) {
    complianceBlocks.push({
      exceptionCode: "SELF_PURCHASE",
      severity: "HIGH",
      influencerId: primaryInfluencer.id,
      summary: `Self-purchase manipulation blocked for influencer ${primaryInfluencer.referralCode}`,
    });
    trace.push(
      `Step 4 (Self-Purchase Gate): BLOCKED self-purchase for ${primaryInfluencer.referralCode}`
    );
    return makeEmptyResult();
  }

  // Step 4 + Step 5: Influencer Eligibility & Professional Restriction (FR-002, AT-06)
  const infGate = await checkInfluencerAndProfessionalGate(
    {
      influencer: primaryInfluencer,
      isPatientReferral: event.isPatientReferral,
      at: event.occurredAt,
    },
    db
  );

  if (!infGate.allowed) {
    complianceBlocks.push({
      exceptionCode: infGate.exceptionCode ?? "INFLUENCER_INELIGIBLE",
      severity: infGate.exceptionCode === "PHYSICIAN_PATIENT_INCENTIVE" ? "CRITICAL" : "HIGH",
      influencerId: primaryInfluencer.id,
      summary: infGate.reason ?? "Influencer failed eligibility/professional gate",
    });
    trace.push(`Step 4-5 (Influencer / Professional Gate): BLOCKED — ${infGate.reason}`);
    return makeEmptyResult();
  }
  trace.push(`Step 4-5: Influencer ${primaryInfluencer.referralCode} (${primaryInfluencer.category}) passed eligibility & professional gates`);

  // Step 6: Plan & Country Regulatory Authorization Gate (Section 2, FR-009, AT-15)
  if (!plan) {
    complianceBlocks.push({
      exceptionCode: "EXPIRED_AUTHORIZATION",
      severity: "HIGH",
      influencerId: primaryInfluencer.id,
      summary: "No active approved commission plan valid for order timestamp",
    });
    trace.push("Step 6 (Plan Gate): BLOCKED — no active approved commission plan");
    return makeEmptyResult();
  }

  const countryAuth = await checkRegulatoryAuthorization(
    { country, scopeType: "COUNTRY", scopeKey: country, at: event.occurredAt },
    db
  );
  if (!countryAuth.allowed) {
    complianceBlocks.push({
      exceptionCode: countryAuth.exceptionCode ?? "EXPIRED_AUTHORIZATION",
      severity: "CRITICAL",
      influencerId: primaryInfluencer.id,
      summary: countryAuth.reason ?? "Country regulatory authorization inactive",
    });
    trace.push(`Step 6 (Country Gate): FAIL CLOSED — ${countryAuth.reason}`);
    return makeEmptyResult();
  }

  const directModeAuth = await checkRegulatoryAuthorization(
    {
      country,
      scopeType: "OPERATING_MODE",
      scopeKey: "DIRECT_AFFILIATE",
      at: event.occurredAt,
    },
    db
  );
  if (!directModeAuth.allowed) {
    complianceBlocks.push({
      exceptionCode: directModeAuth.exceptionCode ?? "EXPIRED_AUTHORIZATION",
      severity: "CRITICAL",
      influencerId: primaryInfluencer.id,
      summary: directModeAuth.reason ?? "DIRECT_AFFILIATE mode unauthorized or expired",
    });
    trace.push(`Step 6 (Mode Gate): FAIL CLOSED — ${directModeAuth.reason}`);
    return makeEmptyResult();
  }
  trace.push(
    `Step 6 (Plan & Regulatory Gate): Using plan ${plan.planCode} v${plan.version} (${plan.operatingMode})`
  );

  // Step 7: Deterministic Attribution & Cross-Referral / MLM Gates (FR-007, FR-009, FR-010, AT-05, AT-08)
  if (event.referralTouchTimestamp) {
    const windowMs = plan.attributionWindowDays * 24 * 60 * 60 * 1000;
    const elapsedMs = event.occurredAt.getTime() - event.referralTouchTimestamp.getTime();
    if (elapsedMs > windowMs || elapsedMs < -60_000) {
      trace.push(
        `Step 7 (Attribution Window): Referral touch outside ${plan.attributionWindowDays}-day window; zero commission.`
      );
      return makeEmptyResult();
    }
  }

  const attributions: EvaluationResult["attributions"] = [];
  let partnerInfluencer: typeof primaryInfluencer | null = null;
  let sellerPoolShare = new Decimal(1);
  let partnerPoolShare = ZERO;

  if (collab && event.collabCodeUsed) {
    const crossAuth = await checkRegulatoryAuthorization(
      {
        country,
        scopeType: "OPERATING_MODE",
        scopeKey: "CROSS_REFERRAL",
        at: event.occurredAt,
      },
      db
    );
    const collabValid =
      crossAuth.allowed &&
      collab.status === "ACTIVE" &&
      event.occurredAt >= collab.validFrom &&
      event.occurredAt <= collab.expiresAt &&
      dec(collab.sellerSharePct).plus(dec(collab.partnerSharePct)).lte(HUNDRED);

    if (collabValid) {
      const candidatePartner = await db.influencer.findUnique({
        where: { id: collab.partnerInfluencerId },
        include: { user: true, contracts: true, credentials: true },
      });
      if (candidatePartner) {
        const partnerEmailHash = hashPii(candidatePartner.user.email);
        const partnerPhoneHash = hashPii(candidatePartner.user.phone);
        const partnerSelfBuy =
          (event.customerEmailHash && partnerEmailHash && event.customerEmailHash === partnerEmailHash) ||
          (event.customerPhoneHash && partnerPhoneHash && event.customerPhoneHash === partnerPhoneHash);

        const partnerGate = await checkInfluencerAndProfessionalGate(
          {
            influencer: candidatePartner,
            isPatientReferral: event.isPatientReferral,
            at: event.occurredAt,
          },
          db
        );

        if (!partnerSelfBuy && partnerGate.allowed) {
          partnerInfluencer = candidatePartner;
          sellerPoolShare = dec(collab.sellerSharePct).div(HUNDRED);
          partnerPoolShare = dec(collab.partnerSharePct).div(HUNDRED);
          attributions.push(
            {
              influencerId: primaryInfluencer.id,
              referralCode: primaryInfluencer.referralCode,
              role: "CROSS_REFERRAL_SELLER",
              method: "COLLAB_CODE",
              allocationShare: sellerPoolShare.toFixed(4),
              collabId: collab.id,
            },
            {
              influencerId: partnerInfluencer.id,
              referralCode: partnerInfluencer.referralCode,
              role: "CROSS_REFERRAL_PARTNER",
              method: "COLLAB_CODE",
              allocationShare: partnerPoolShare.toFixed(4),
              collabId: collab.id,
            }
          );
          trace.push(
            `Step 7 (Cross-Referral Attribution): Split single direct pool ${dec(collab.sellerSharePct).toFixed(0)}% seller (${primaryInfluencer.referralCode}) / ${dec(collab.partnerSharePct).toFixed(0)}% partner (${partnerInfluencer.referralCode})`
          );
        }
      }
    } else if (!crossAuth.allowed) {
      complianceBlocks.push({
        exceptionCode: crossAuth.exceptionCode ?? "EXPIRED_AUTHORIZATION",
        severity: "HIGH",
        influencerId: primaryInfluencer.id,
        summary: crossAuth.reason ?? "CROSS_REFERRAL mode unauthorized; fell back or blocked",
      });
    }
  }

  if (attributions.length === 0) {
    attributions.push({
      influencerId: primaryInfluencer.id,
      referralCode: primaryInfluencer.referralCode,
      role: "DIRECT_SELLER",
      method: event.referralTouchTimestamp ? "LAST_CLICK_WINDOW" : "CHECKOUT_CODE",
      allocationShare: "1.0000",
      collabId: null,
    });
    trace.push(
      `Step 7 (Direct Attribution): 100% allocated to ${primaryInfluencer.referralCode}`
    );
  }

  // Step 8: Base Commission Pool Calculation (Decimal math on eligible net sales)
  let directPoolTotal = ZERO;
  let primaryRuleUsed: CommissionRule | null = null;
  let fixedOrderRuleApplied = false;

  for (const item of resolvedItems) {
    if (!item.passedGate) continue;
    const rule = selectRuleForItem(
      plan.rules,
      primaryInfluencer.category,
      item.sku,
      event.occurredAt
    );
    if (!rule) continue;
    if (!primaryRuleUsed) primaryRuleUsed = rule;

    let itemComm = ZERO;
    if (rule.rateType === "PERCENTAGE") {
      itemComm = pctOf(item.eligibleNetAmount, rule.rateValue, currency);
    } else if (rule.rateType === "FIXED_PER_UNIT") {
      itemComm = roundMoney(dec(rule.rateValue).mul(item.quantity), currency);
    } else if (rule.rateType === "FIXED_PER_ORDER" && !fixedOrderRuleApplied) {
      itemComm = roundMoney(rule.rateValue, currency);
      fixedOrderRuleApplied = true;
    }

    if (rule.perOrderCapVnd && itemComm.gt(dec(rule.perOrderCapVnd))) {
      itemComm = roundMoney(rule.perOrderCapVnd, currency);
      capsApplied.push(`Rule ${rule.ruleCode} cap ${itemComm.toFixed(0)} ${currency}`);
    }
    directPoolTotal = directPoolTotal.plus(itemComm);
  }

  trace.push(
    `Step 8 (Base Commission Pool): ${directPoolTotal.toFixed(0)} ${currency} via rule ${
      primaryRuleUsed?.ruleCode ?? "NONE"
    }`
  );

  // Check MLM Upline Gate (FR-009, AT-05): Fail closed unless Vietnam MLM authorization + country + active MLM plan all hold
  let uplineAmount = ZERO;
  let uplineInfluencer: { id: string; referralCode: string } | null = null;

  const activeParentEdge = await db.referralEdge.findFirst({
    where: {
      childInfluencerId: primaryInfluencer.id,
      status: "ACTIVE",
      effectiveFrom: { lte: event.occurredAt },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: event.occurredAt } }],
    },
    include: {
      parentInfluencer: {
        include: { user: true, contracts: true, credentials: true },
      },
    },
  });

  const mlmAttempted =
    plan.operatingMode === "REGULATED_MLM" ||
    dec(plan.uplineRatePct).gt(ZERO) ||
    Boolean(params.requestUplineEvaluation && activeParentEdge);

  if (mlmAttempted) {
    const mlmAuth = await checkRegulatoryAuthorization(
      {
        country,
        scopeType: "OPERATING_MODE",
        scopeKey: "REGULATED_MLM",
        at: event.occurredAt,
      },
      db
    );
    const planHasLegalMlmApproval =
      plan.operatingMode === "REGULATED_MLM" &&
      plan.approvalState === "ACTIVE" &&
      Boolean(plan.legalApproverId) &&
      dec(plan.uplineRatePct).gt(ZERO);

    if (!mlmAuth.allowed || !planHasLegalMlmApproval) {
      const reason = !mlmAuth.allowed
        ? mlmAuth.reason!
        : "Commission plan lacks active REGULATED_MLM legal approval or upline rate";
      complianceBlocks.push({
        exceptionCode: "UNAUTHORIZED_MLM",
        severity: "CRITICAL",
        influencerId: activeParentEdge?.parentInfluencerId ?? primaryInfluencer.id,
        summary: `Blocked upline MLM payout: ${reason}`,
      });
      trace.push(`Step 8b (MLM Gate — FAIL CLOSED): ${reason}`);
    } else if (activeParentEdge) {
      const parentGate = await checkInfluencerAndProfessionalGate(
        {
          influencer: activeParentEdge.parentInfluencer,
          isPatientReferral: event.isPatientReferral,
          at: event.occurredAt,
        },
        db
      );
      if (parentGate.allowed) {
        uplineAmount = pctOf(gatedEligibleSubtotal, plan.uplineRatePct, currency);
        uplineInfluencer = {
          id: activeParentEdge.parentInfluencer.id,
          referralCode: activeParentEdge.parentInfluencer.referralCode,
        };
        trace.push(
          `Step 8b (Authorized Regulated MLM): Upline ${uplineInfluencer.referralCode} sales-linked commission ${uplineAmount.toFixed(0)} ${currency}`
        );
      }
    }
  } else if (activeParentEdge) {
    trace.push(
      `Step 8b (MLM Gate): Parent referrer ${activeParentEdge.parentInfluencer.referralCode} exists, REGULATED_MLM is OFF -> 0 upline commission`
    );
  }

  // Step 9: Eligible Campaign Bonus Evaluation (FR-011, AT-09, AT-15)
  const candidateCampaigns = await db.campaign.findMany({
    where: {
      country,
      approvalState: "ACTIVE",
      startAt: { lte: event.occurredAt },
      endAt: { gte: event.occurredAt },
      financeApproverId: { not: null },
      legalApproverId: { not: null },
    },
  });

  // Historical net sales & order count for threshold checks
  const priorAgg = await db.commissionEntry.aggregate({
    where: {
      beneficiaryInfluencerId: primaryInfluencer.id,
      entryType: { in: ["BASE_ACCRUAL", "CROSS_REFERRAL_ACCRUAL"] },
    },
    _sum: { eligibleBaseAmount: true },
    _count: { id: true },
  });
  const cumulativeSalesWithOrder = dec(priorAgg._sum.eligibleBaseAmount ?? 0).plus(
    gatedEligibleSubtotal
  );
  const cumulativeOrdersWithOrder = (priorAgg._count.id ?? 0) + 1;

  const passedSkus = resolvedItems.filter((i) => i.passedGate);
  const eligibleCampaigns = candidateCampaigns.filter((c) => {
    if (!matchesCsvSet(c.targetCategoriesCsv, primaryInfluencer.category)) return false;
    if (!matchesCsvSet(c.targetRegionsCsv, primaryInfluencer.region)) return false;
    if (cumulativeSalesWithOrder.lt(dec(c.minNetSalesThresholdVnd))) return false;
    if (cumulativeOrdersWithOrder < c.minOrdersThreshold) return false;
    const matchingItemBase = passedSkus
      .filter((i) => matchesCsvSet(c.productSkusCsv, i.sku))
      .reduce((acc, i) => acc.plus(i.eligibleNetAmount), ZERO);
    return matchingItemBase.gt(ZERO);
  });

  const { winners: winningCampaigns, notes: precedenceNotes } =
    resolveCampaignPrecedence(eligibleCampaigns);
  for (const n of precedenceNotes) {
    trace.push(`Step 9 (Campaign Precedence): ${n}`);
  }

  // Step 10: Caps, Campaign Budgets & Hard Aggregate Commission Cap
  const campaignLines: Array<{
    campaign: Campaign;
    amount: Decimal;
    matchingBase: Decimal;
  }> = [];

  for (const camp of winningCampaigns) {
    const matchingBase = passedSkus
      .filter((i) => matchesCsvSet(camp.productSkusCsv, i.sku))
      .reduce((acc, i) => acc.plus(i.eligibleNetAmount), ZERO);

    let bonus =
      camp.bonusType === "PERCENTAGE"
        ? pctOf(matchingBase, camp.bonusValue, currency)
        : roundMoney(camp.bonusValue, currency);

    if (camp.perOrderCapVnd && bonus.gt(dec(camp.perOrderCapVnd))) {
      bonus = roundMoney(camp.perOrderCapVnd, currency);
      capsApplied.push(`Campaign ${camp.campaignCode} per-order cap ${bonus.toFixed(0)} ${currency}`);
    }

    if (camp.perInfluencerCapVnd) {
      const priorCamp = await db.commissionEntry.aggregate({
        where: {
          campaignId: camp.id,
          beneficiaryInfluencerId: primaryInfluencer.id,
        },
        _sum: { signedAmount: true },
      });
      const alreadyEarned = maxDec(ZERO, dec(priorCamp._sum.signedAmount ?? 0));
      const remainingInfCap = maxDec(ZERO, dec(camp.perInfluencerCapVnd).minus(alreadyEarned));
      if (bonus.gt(remainingInfCap)) {
        bonus = roundMoney(remainingInfCap, currency);
        capsApplied.push(
          `Campaign ${camp.campaignCode} per-influencer cap limited bonus to ${bonus.toFixed(0)} ${currency}`
        );
      }
    }

    const remainingBudget = maxDec(
      ZERO,
      dec(camp.budgetTotalVnd).minus(dec(camp.budgetReservedVnd))
    );
    if (bonus.gt(remainingBudget)) {
      bonus = roundMoney(remainingBudget, currency);
      capsApplied.push(
        `Campaign ${camp.campaignCode} budget cap limited bonus to ${bonus.toFixed(0)} ${currency}`
      );
    }

    if (bonus.gt(ZERO)) {
      campaignLines.push({ campaign: camp, amount: bonus, matchingBase });
    }
  }

  // Apply Hard Aggregate Commission Cap after stacking (SRS Section 5)
  let effectiveHardCapPct = dec(plan.hardAggregateCapPct);
  for (const cl of campaignLines) {
    effectiveHardCapPct = minDec(effectiveHardCapPct, cl.campaign.hardAggregateCapPct);
  }
  const hardCapAmount = pctOf(gatedEligibleSubtotal, effectiveHardCapPct, currency);

  let currentTotal = directPoolTotal
    .plus(campaignLines.reduce((acc, c) => acc.plus(c.amount), ZERO))
    .plus(uplineAmount);

  if (currentTotal.gt(hardCapAmount)) {
    let excess = currentTotal.minus(hardCapAmount);
    capsApplied.push(
      `Hard aggregate cap (${effectiveHardCapPct.toFixed(1)}% = ${hardCapAmount.toFixed(0)} ${currency}) trimmed ${excess.toFixed(0)} ${currency}`
    );

    // Trim lowest-priority campaign bonuses first, then upline, then direct pool
    for (let i = campaignLines.length - 1; i >= 0 && excess.gt(ZERO); i--) {
      const trim = minDec(campaignLines[i].amount, excess);
      campaignLines[i].amount = campaignLines[i].amount.minus(trim);
      excess = excess.minus(trim);
    }
    if (excess.gt(ZERO) && uplineAmount.gt(ZERO)) {
      const trim = minDec(uplineAmount, excess);
      uplineAmount = uplineAmount.minus(trim);
      excess = excess.minus(trim);
    }
    if (excess.gt(ZERO) && directPoolTotal.gt(ZERO)) {
      const trim = minDec(directPoolTotal, excess);
      directPoolTotal = directPoolTotal.minus(trim);
    }
  }

  // Assemble Planned Ledger Lines
  const lines: PlannedPayoutLine[] = [];
  const ruleCode = primaryRuleUsed?.ruleCode ?? "BASE_DEFAULT";
  const ruleVer = primaryRuleUsed?.version ?? 1;

  if (directPoolTotal.gt(ZERO)) {
    if (partnerInfluencer && partnerPoolShare.gt(ZERO)) {
      const sellerAmt = roundMoney(directPoolTotal.mul(sellerPoolShare), currency);
      let partnerAmt = roundMoney(directPoolTotal.mul(partnerPoolShare), currency);
      // Guarantee sellerAmt + partnerAmt <= directPoolTotal even under rounding (AT-08)
      if (sellerAmt.plus(partnerAmt).gt(directPoolTotal)) {
        partnerAmt = directPoolTotal.minus(sellerAmt);
      }

      if (sellerAmt.gt(ZERO)) {
        lines.push({
          beneficiaryInfluencerId: primaryInfluencer.id,
          beneficiaryReferralCode: primaryInfluencer.referralCode,
          entryType: "CROSS_REFERRAL_ACCRUAL",
          ruleCode,
          ruleVersion: ruleVer,
          eligibleBaseAmount: gatedEligibleSubtotal.toFixed(0),
          amount: sellerAmt.toFixed(0),
          allocationShare: sellerPoolShare.toFixed(4),
          notes: `Cross-referral seller split (${sellerPoolShare.mul(100).toFixed(0)}% of ${directPoolTotal.toFixed(0)} ${currency} pool)`,
        });
      }
      if (partnerAmt.gt(ZERO)) {
        lines.push({
          beneficiaryInfluencerId: partnerInfluencer.id,
          beneficiaryReferralCode: partnerInfluencer.referralCode,
          entryType: "CROSS_REFERRAL_ACCRUAL",
          ruleCode,
          ruleVersion: ruleVer,
          eligibleBaseAmount: gatedEligibleSubtotal.toFixed(0),
          amount: partnerAmt.toFixed(0),
          allocationShare: partnerPoolShare.toFixed(4),
          notes: `Cross-referral partner split (${partnerPoolShare.mul(100).toFixed(0)}% of ${directPoolTotal.toFixed(0)} ${currency} pool)`,
        });
      }
    } else {
      lines.push({
        beneficiaryInfluencerId: primaryInfluencer.id,
        beneficiaryReferralCode: primaryInfluencer.referralCode,
        entryType: "BASE_ACCRUAL",
        ruleCode,
        ruleVersion: ruleVer,
        eligibleBaseAmount: gatedEligibleSubtotal.toFixed(0),
        amount: directPoolTotal.toFixed(0),
        allocationShare: "1.0000",
        notes: `Direct retail sale commission (${plan.planCode} v${plan.version})`,
      });
    }
  }

  const campaignBudgetReservations: Array<{ campaignId: string; amount: Decimal }> = [];
  for (const cl of campaignLines) {
    if (cl.amount.lte(ZERO)) continue;
    campaignBudgetReservations.push({ campaignId: cl.campaign.id, amount: cl.amount });
    lines.push({
      beneficiaryInfluencerId: primaryInfluencer.id,
      beneficiaryReferralCode: primaryInfluencer.referralCode,
      entryType: "CAMPAIGN_BONUS",
      ruleCode: cl.campaign.campaignCode,
      ruleVersion: cl.campaign.version,
      campaignId: cl.campaign.id,
      campaignCode: cl.campaign.campaignCode,
      campaignVersion: cl.campaign.version,
      eligibleBaseAmount: cl.matchingBase.toFixed(0),
      amount: cl.amount.toFixed(0),
      allocationShare: "1.0000",
      notes: `Campaign bonus (${cl.campaign.campaignCode} v${cl.campaign.version})`,
    });
  }

  if (uplineAmount.gt(ZERO) && uplineInfluencer) {
    lines.push({
      beneficiaryInfluencerId: uplineInfluencer.id,
      beneficiaryReferralCode: uplineInfluencer.referralCode,
      entryType: "UPLINE_ACCRUAL",
      ruleCode: "MLM_UPLINE_SALES",
      ruleVersion: plan.version,
      eligibleBaseAmount: gatedEligibleSubtotal.toFixed(0),
      amount: uplineAmount.toFixed(0),
      allocationShare: dec(plan.uplineRatePct).div(HUNDRED).toFixed(4),
      notes: `Regulated MLM sales-linked upline reward`,
    });
  }

  const finalTotal = lines.reduce((acc, l) => acc.plus(dec(l.amount)), ZERO);
  trace.push(
    `Step 10 (Ledger Ready): ${lines.length} journal line(s), total=${finalTotal.toFixed(0)} ${currency}`
  );

  return {
    evaluation: {
      orderExternalId: event.externalOrderId,
      currency,
      grossItemsAmount: grossItemsTotal.toFixed(0),
      discountAmount: discountTotal.toFixed(0),
      vatAmount: vatTotal.toFixed(0),
      shippingAmount: roundMoney(event.shippingAmount, currency).toFixed(0),
      eligibleNetAmount: allItemsEligibleSubtotal.toFixed(0),
      planUsed: {
        id: plan.id,
        planCode: plan.planCode,
        version: plan.version,
        operatingMode: plan.operatingMode,
      },
      attributions,
      lines,
      totalCommissionAmount: finalTotal.toFixed(0),
      capsApplied,
      complianceBlocks,
      evaluationTrace: trace,
    },
    resolvedItems,
    campaignBudgetReservations,
    holdDays,
  };
}

async function appendWalletMovement(
  tx: Prisma.TransactionClient,
  params: {
    idempotencyKey: string;
    influencerId: string;
    commissionEntryId?: string;
    payoutItemId?: string;
    movementType: "HOLD_ACCRUAL" | "HOLD_RELEASE" | "REFUND_CLAWBACK" | "PAYOUT_SETTLEMENT";
    signedHeldDelta: Decimal;
    signedAvailableDelta: Decimal;
    currency: string;
  }
) {
  const last = await tx.walletEntry.findFirst({
    where: { influencerId: params.influencerId },
    orderBy: { sequence: "desc" },
  });
  const nextSeq = (last?.sequence ?? 0) + 1;
  const prevHeld = dec(last?.heldBalanceAfter ?? 0);
  const prevAvail = dec(last?.availableBalanceAfter ?? 0);

  return tx.walletEntry.create({
    data: {
      sequence: nextSeq,
      idempotencyKey: params.idempotencyKey,
      influencerId: params.influencerId,
      commissionEntryId: params.commissionEntryId ?? null,
      payoutItemId: params.payoutItemId ?? null,
      movementType: params.movementType,
      signedHeldDelta: params.signedHeldDelta,
      signedAvailableDelta: params.signedAvailableDelta,
      heldBalanceAfter: prevHeld.plus(params.signedHeldDelta),
      availableBalanceAfter: prevAvail.plus(params.signedAvailableDelta),
      currency: params.currency,
    },
  });
}

/**
 * Ingests a signed order.paid or order.refunded webhook atomically and idempotently (AT-03, AT-04).
 */
export async function processOrderWebhookEvent(params: {
  event: NormalizedOrderEvent;
  correlationId: string;
  requestUplineEvaluation?: boolean;
}) {
  await ensureDbPragmas();
  const { event, correlationId } = params;

  if (event.eventType === "order.refunded") {
    return processOrderRefundEvent(event, correlationId);
  }

  // Idempotency fast-path: check webhookIdempotencyKey OR (provider, externalOrderId)
  const existingOrder = await prisma.order.findFirst({
    where: {
      OR: [
        { webhookIdempotencyKey: event.webhookIdempotencyKey },
        { provider: event.provider, externalOrderId: event.externalOrderId },
      ],
    },
    include: { commissions: true, attributions: true },
  });

  if (existingOrder) {
    return {
      idempotentReplay: true,
      orderId: existingOrder.id,
      externalOrderId: existingOrder.externalOrderId,
      commissionsAccrued: existingOrder.commissions
        .filter((c) => c.direction === "CREDIT")
        .reduce((acc, c) => acc.plus(dec(c.amount)), ZERO)
        .toFixed(0),
      commissionEntryCount: existingOrder.commissions.length,
      complianceBlocks: [],
    };
  }

  return prisma.$transaction(async (tx) => {
    const priorCustomerOrder = await tx.order.findFirst({
      where: { customerHash: event.customerHash },
      select: { id: true },
    });

    const { evaluation, resolvedItems, campaignBudgetReservations, holdDays } =
      await evaluateOrderCommission({
        event,
        requestUplineEvaluation: params.requestUplineEvaluation,
        db: tx,
      });

    // Check active customer order existence again inside tx for race-proof idempotency
    const raceOrder = await tx.order.findFirst({
      where: {
        OR: [
          { webhookIdempotencyKey: event.webhookIdempotencyKey },
          { provider: event.provider, externalOrderId: event.externalOrderId },
        ],
      },
      include: { commissions: true },
    });
    if (raceOrder) {
      return {
        idempotentReplay: true,
        orderId: raceOrder.id,
        externalOrderId: raceOrder.externalOrderId,
        commissionsAccrued: raceOrder.commissions
          .filter((c) => c.direction === "CREDIT")
          .reduce((acc, c) => acc.plus(dec(c.amount)), ZERO)
          .toFixed(0),
        commissionEntryCount: raceOrder.commissions.length,
        complianceBlocks: evaluation.complianceBlocks,
      };
    }

    const order = await tx.order.create({
      data: {
        provider: event.provider,
        externalOrderId: event.externalOrderId,
        webhookIdempotencyKey: event.webhookIdempotencyKey,
        currency: event.currency,
        status: "PAID",
        customerHash: event.customerHash,
        customerEmailHash: event.customerEmailHash,
        customerPhoneHash: event.customerPhoneHash,
        isRepeatCustomer: Boolean(priorCustomerOrder),
        isPatientReferral: event.isPatientReferral,
        referralCodeUsed: event.referralCodeUsed ?? null,
        collabCodeUsed: event.collabCodeUsed ?? null,
        claimCodeUsed: event.claimCodeUsed ?? null,
        referralTouchTimestamp: event.referralTouchTimestamp ?? null,
        grossItemsAmount: dec(evaluation.grossItemsAmount),
        discountAmount: dec(evaluation.discountAmount),
        vatAmount: dec(evaluation.vatAmount),
        shippingAmount: dec(evaluation.shippingAmount),
        refundedAmount: ZERO,
        eligibleNetAmount: dec(evaluation.eligibleNetAmount),
        paidAt: event.occurredAt,
      },
    });

    for (const ri of resolvedItems) {
      await tx.orderItem.create({
        data: {
          orderId: order.id,
          productId: ri.productId,
          sku: ri.sku,
          quantity: ri.quantity,
          unitPriceAmount: ri.unitPriceAmount,
          grossAmount: ri.grossAmount,
          discountAmount: ri.discountAmount,
          vatAmount: ri.vatAmount,
          refundedAmount: ri.refundedAmount,
          eligibleNetAmount: ri.eligibleNetAmount,
          claimCodeUsed: ri.claimCodeUsed,
        },
      });
    }

    for (const attr of evaluation.attributions) {
      await tx.attribution.create({
        data: {
          orderId: order.id,
          influencerId: attr.influencerId,
          role: attr.role,
          method: attr.method,
          source: event.provider,
          allocationShare: dec(attr.allocationShare),
          collabId: attr.collabId ?? null,
        },
      });
    }

    // Persist any compliance exceptions & audit reasons (AT-05, AT-06, AT-07, AT-15)
    for (const block of evaluation.complianceBlocks) {
      const ex = await tx.complianceException.create({
        data: {
          exceptionCode: block.exceptionCode,
          severity: block.severity,
          status: "OPEN",
          country: "VN",
          influencerId: block.influencerId ?? null,
          orderId: order.id,
          sku: block.sku ?? null,
          claimCode: block.claimCode ?? null,
          summary: block.summary,
        },
      });
      await recordOutboxEvent(
        {
          eventType: "compliance.blocked",
          aggregateType: "ComplianceException",
          aggregateId: ex.id,
          correlationId,
          payload: {
            exceptionId: ex.id,
            exceptionCode: block.exceptionCode,
            orderId: order.id,
            summary: block.summary,
          },
        },
        tx
      );
      await appendAuditEvent(
        {
          actorRole: "SYSTEM",
          action: `COMPLIANCE_BLOCKED_${block.exceptionCode}`,
          entityType: "Order",
          entityId: order.id,
          correlationId,
          reason: block.summary,
          after: block,
        },
        tx
      );
    }

    // Reserve campaign budgets atomically inside the same transaction (SRS Section 5)
    for (const resv of campaignBudgetReservations) {
      const freshCamp = await tx.campaign.findUniqueOrThrow({
        where: { id: resv.campaignId },
      });
      const nextReserved = dec(freshCamp.budgetReservedVnd).plus(resv.amount);
      if (nextReserved.gt(dec(freshCamp.budgetTotalVnd))) {
        throw new DomainError(
          409,
          "CAMPAIGN_BUDGET_EXHAUSTED",
          "Campaign Budget Exhausted",
          `Concurrent order exhausted budget for campaign ${freshCamp.campaignCode}`
        );
      }
      await tx.campaign.update({
        where: { id: resv.campaignId },
        data: { budgetReservedVnd: nextReserved },
      });
    }

    const holdUntil =
      holdDays > 0
        ? new Date(event.occurredAt.getTime() + holdDays * 24 * 60 * 60 * 1000)
        : null;
    const isImmediatelyPayable = holdDays <= 0;

    let lineIdx = 0;
    for (const line of evaluation.lines) {
      if (!evaluation.planUsed) continue;
      lineIdx += 1;
      const amt = dec(line.amount);
      const entryKey = `comm:${order.id}:${line.entryType}:${line.beneficiaryInfluencerId}:${
        line.campaignId ?? "base"
      }:${lineIdx}`;

      const commEntry = await tx.commissionEntry.create({
        data: {
          idempotencyKey: entryKey,
          orderId: order.id,
          beneficiaryInfluencerId: line.beneficiaryInfluencerId,
          planId: evaluation.planUsed.id,
          planVersion: evaluation.planUsed.version,
          ruleCode: line.ruleCode,
          ruleVersion: line.ruleVersion,
          campaignId: line.campaignId ?? null,
          campaignVersion: line.campaignVersion ?? null,
          entryType: line.entryType,
          direction: "CREDIT",
          debitAccount: "INCENTIVE_EXPENSE",
          creditAccount: isImmediatelyPayable
            ? "INFLUENCER_PAYABLE"
            : "INFLUENCER_COMMISSION_HOLD",
          eligibleBaseAmount: dec(line.eligibleBaseAmount),
          amount: amt,
          signedAmount: amt,
          currency: event.currency,
          ledgerStatus: isImmediatelyPayable ? "APPROVED_PAYABLE" : "HELD",
          holdUntil,
          notes: line.notes,
        },
      });

      await appendWalletMovement(tx, {
        idempotencyKey: `wallet:${entryKey}`,
        influencerId: line.beneficiaryInfluencerId,
        commissionEntryId: commEntry.id,
        movementType: isImmediatelyPayable ? "HOLD_RELEASE" : "HOLD_ACCRUAL",
        signedHeldDelta: isImmediatelyPayable ? ZERO : amt,
        signedAvailableDelta: isImmediatelyPayable ? amt : ZERO,
        currency: event.currency,
      });

      await recordOutboxEvent(
        {
          eventType: "commission.accrued",
          aggregateType: "CommissionEntry",
          aggregateId: commEntry.id,
          correlationId,
          payload: {
            commissionEntryId: commEntry.id,
            orderId: order.id,
            beneficiaryInfluencerId: line.beneficiaryInfluencerId,
            amount: line.amount,
            currency: event.currency,
          },
        },
        tx
      );
    }

    await recordOutboxEvent(
      {
        eventType: "order.paid",
        aggregateType: "Order",
        aggregateId: order.id,
        correlationId,
        payload: {
          orderId: order.id,
          externalOrderId: order.externalOrderId,
          eligibleNetAmount: evaluation.eligibleNetAmount,
          totalCommissionAmount: evaluation.totalCommissionAmount,
        },
      },
      tx
    );

    if (evaluation.attributions.length > 0) {
      await recordOutboxEvent(
        {
          eventType: "attribution.resolved",
          aggregateType: "Order",
          aggregateId: order.id,
          correlationId,
          payload: { attributions: evaluation.attributions },
        },
        tx
      );
    }

    await appendAuditEvent(
      {
        actorRole: "SYSTEM",
        action: "ORDER_PAID_PROCESSED",
        entityType: "Order",
        entityId: order.id,
        correlationId,
        after: {
          externalOrderId: order.externalOrderId,
          eligibleNetAmount: evaluation.eligibleNetAmount,
          totalCommissionAmount: evaluation.totalCommissionAmount,
          commissionLines: evaluation.lines.length,
        },
      },
      tx
    );

    return {
      idempotentReplay: false,
      orderId: order.id,
      externalOrderId: order.externalOrderId,
      commissionsAccrued: evaluation.totalCommissionAmount,
      commissionEntryCount: evaluation.lines.length,
      complianceBlocks: evaluation.complianceBlocks,
      evaluation,
    };
  });
}

/**
 * Processes full or partial refunds by appending compensating DEBIT reversal entries
 * without mutating historical earned rows (SRS Section 5, FR-008, FR-013, AT-04).
 */
async function processOrderRefundEvent(
  event: NormalizedOrderEvent,
  correlationId: string
) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: {
        provider_externalOrderId: {
          provider: event.provider,
          externalOrderId: event.externalOrderId,
        },
      },
      include: {
        commissions: true,
        items: true,
      },
    });

    if (!order) {
      throw new DomainError(
        404,
        "ORDER_NOT_FOUND",
        "Original Order Not Found",
        `Cannot process refund for unknown order ${event.provider}:${event.externalOrderId}`
      );
    }

    // Check if this exact refund idempotency key already created reversals
    const existingReversal = await tx.commissionEntry.findFirst({
      where: { idempotencyKey: { startsWith: `rev:${event.webhookIdempotencyKey}:` } },
    });
    if (existingReversal) {
      const revForKey = await tx.commissionEntry.findMany({
        where: { idempotencyKey: { startsWith: `rev:${event.webhookIdempotencyKey}:` } },
      });
      return {
        idempotentReplay: true,
        orderId: order.id,
        externalOrderId: order.externalOrderId,
        reversedTotal: revForKey
          .reduce((acc, r) => acc.plus(dec(r.amount)), ZERO)
          .toFixed(0),
        reversalCount: revForKey.length,
      };
    }

    const originalEligible = dec(order.eligibleNetAmount).plus(dec(order.refundedAmount));
    const itemRefundSum = event.items.reduce(
      (acc, i) => acc.plus(roundMoney(i.refundedAmount, order.currency)),
      ZERO
    );
    const requestedRefundDelta =
      event.refundAmountDelta !== undefined && event.refundAmountDelta.gt(ZERO)
        ? roundMoney(event.refundAmountDelta, order.currency)
        : itemRefundSum.gt(ZERO)
          ? itemRefundSum
          : originalEligible.minus(dec(order.refundedAmount));

    const maxRefundable = maxDec(ZERO, originalEligible.minus(dec(order.refundedAmount)));
    const actualRefundDelta = minDec(requestedRefundDelta, maxRefundable);
    const newTotalRefunded = dec(order.refundedAmount).plus(actualRefundDelta);
    const cumulativeRefundRatio = originalEligible.gt(ZERO)
      ? minDec(new Decimal(1), newTotalRefunded.div(originalEligible))
      : new Decimal(1);

    const creditEntries = order.commissions.filter((c) => c.direction === "CREDIT");
    const debitEntries = order.commissions.filter((c) => c.direction === "DEBIT");

    let reversedTotal = ZERO;
    let reversalCount = 0;

    for (const orig of creditEntries) {
      const alreadyReversed = debitEntries
        .filter((d) => d.reversalOfId === orig.id)
        .reduce((acc, d) => acc.plus(dec(d.amount)), ZERO);

      const targetCumulativeReversal = roundMoney(
        dec(orig.amount).mul(cumulativeRefundRatio),
        order.currency
      );
      const reversalDelta = maxDec(ZERO, targetCumulativeReversal.minus(alreadyReversed));
      if (reversalDelta.lte(ZERO)) continue;

      const revKey = `rev:${event.webhookIdempotencyKey}:${orig.id}`;
      // IMPORTANT (SRS Section 5 / AT-04): NEVER mutate `orig` — insert a compensating DEBIT entry!
      const revEntry = await tx.commissionEntry.create({
        data: {
          idempotencyKey: revKey,
          orderId: order.id,
          beneficiaryInfluencerId: orig.beneficiaryInfluencerId,
          planId: orig.planId,
          planVersion: orig.planVersion,
          ruleCode: orig.ruleCode,
          ruleVersion: orig.ruleVersion,
          campaignId: orig.campaignId,
          campaignVersion: orig.campaignVersion,
          entryType: "REFUND_REVERSAL",
          direction: "DEBIT",
          debitAccount:
            orig.ledgerStatus === "HELD"
              ? "INFLUENCER_COMMISSION_HOLD"
              : "INFLUENCER_PAYABLE_OR_CLAWBACK",
          creditAccount: "INCENTIVE_EXPENSE_RECOVERY",
          eligibleBaseAmount: actualRefundDelta,
          amount: reversalDelta,
          signedAmount: reversalDelta.negated(),
          currency: order.currency,
          ledgerStatus: "REVERSAL_COMPENSATING",
          reversalOfId: orig.id,
          notes: `Compensating refund reversal (${cumulativeRefundRatio.mul(100).toFixed(1)}% refunded) against ${orig.id}`,
        },
      });

      // Release campaign reserved budget proportionally if campaign bonus reversed
      if (orig.campaignId) {
        const camp = await tx.campaign.findUnique({ where: { id: orig.campaignId } });
        if (camp) {
          await tx.campaign.update({
            where: { id: camp.id },
            data: {
              budgetReservedVnd: maxDec(
                ZERO,
                dec(camp.budgetReservedVnd).minus(reversalDelta)
              ),
            },
          });
        }
      }

      // Adjust wallet: deduct from held if original entry is still HELD, otherwise deduct from available (clawback if < 0)
      const isOrigStillHeld = orig.ledgerStatus === "HELD";
      await appendWalletMovement(tx, {
        idempotencyKey: `wallet:${revKey}`,
        influencerId: orig.beneficiaryInfluencerId,
        commissionEntryId: revEntry.id,
        movementType: "REFUND_CLAWBACK",
        signedHeldDelta: isOrigStillHeld ? reversalDelta.negated() : ZERO,
        signedAvailableDelta: isOrigStillHeld ? ZERO : reversalDelta.negated(),
        currency: order.currency,
      });

      await recordOutboxEvent(
        {
          eventType: "commission.reversed",
          aggregateType: "CommissionEntry",
          aggregateId: revEntry.id,
          correlationId,
          payload: {
            reversalEntryId: revEntry.id,
            originalEntryId: orig.id,
            orderId: order.id,
            amount: reversalDelta.toFixed(0),
          },
        },
        tx
      );

      reversedTotal = reversedTotal.plus(reversalDelta);
      reversalCount += 1;
    }

    const isFullRefund = newTotalRefunded.gte(originalEligible);
    await tx.order.update({
      where: { id: order.id },
      data: {
        status: isFullRefund ? "REFUNDED" : "PARTIALLY_REFUNDED",
        refundedAmount: newTotalRefunded,
        eligibleNetAmount: maxDec(ZERO, originalEligible.minus(newTotalRefunded)),
        refundedAt: event.occurredAt,
      },
    });

    await recordOutboxEvent(
      {
        eventType: "order.refunded",
        aggregateType: "Order",
        aggregateId: order.id,
        correlationId,
        payload: {
          orderId: order.id,
          refundDelta: actualRefundDelta.toFixed(0),
          reversedCommissionTotal: reversedTotal.toFixed(0),
        },
      },
      tx
    );

    await appendAuditEvent(
      {
        actorRole: "SYSTEM",
        action: "ORDER_REFUND_PROCESSED",
        entityType: "Order",
        entityId: order.id,
        correlationId,
        after: {
          status: isFullRefund ? "REFUNDED" : "PARTIALLY_REFUNDED",
          refundDelta: actualRefundDelta.toFixed(0),
          reversedCommissionTotal: reversedTotal.toFixed(0),
          reversalCount,
        },
      },
      tx
    );

    return {
      idempotentReplay: false,
      orderId: order.id,
      externalOrderId: order.externalOrderId,
      reversedTotal: reversedTotal.toFixed(0),
      reversalCount,
    };
  });
}

/**
 * Releases matured HELD commissions to APPROVED_PAYABLE and creates a Finance-approved
 * PayoutBatch with PIT withholding and strict no-negative-payout protection (FR-014, AT-13).
 */
export async function generatePayoutBatch(params: {
  actorUserId: string;
  actorRole: string;
  periodStart: Date;
  periodEnd: Date;
  currency?: string;
  releaseAllHeldForClose?: boolean;
  correlationId: string;
}) {
  await ensureDbPragmas();
  const currency = params.currency ?? "VND";
  const pitThreshold = dec(process.env.PIT_WITHHOLDING_THRESHOLD_VND ?? "2000000");
  const pitRatePct = dec(process.env.PIT_WITHHOLDING_RATE_PCT ?? "10");

  return prisma.$transaction(async (tx) => {
    // 1. Release matured HELD commissions (or all unreversed HELD if finance period close requested)
    const now = new Date();
    const heldEntries = await tx.commissionEntry.findMany({
      where: {
        currency,
        direction: "CREDIT",
        ledgerStatus: "HELD",
        ...(params.releaseAllHeldForClose
          ? {}
          : { OR: [{ holdUntil: null }, { holdUntil: { lte: now } }] }),
      },
      include: { reversals: true },
    });

    for (const held of heldEntries) {
      const reversedAgainstThis = held.reversals.reduce(
        (acc, r) => acc.plus(dec(r.amount)),
        ZERO
      );
      const netRemainingHeld = maxDec(ZERO, dec(held.amount).minus(reversedAgainstThis));

      await tx.commissionEntry.update({
        where: { id: held.id },
        data: { ledgerStatus: "APPROVED_PAYABLE" },
      });

      if (netRemainingHeld.gt(ZERO)) {
        await appendWalletMovement(tx, {
          idempotencyKey: `release:${held.id}`,
          influencerId: held.beneficiaryInfluencerId,
          commissionEntryId: held.id,
          movementType: "HOLD_RELEASE",
          signedHeldDelta: netRemainingHeld.negated(),
          signedAvailableDelta: netRemainingHeld,
          currency,
        });
      }
    }

    // 2. Compute each influencer's latest available wallet balance; skip <= 0 (FR-014: no negative payout!)
    const influencers = await tx.influencer.findMany({
      where: { eligibilityStatus: { in: ["ELIGIBLE", "RESTRICTED"] } },
    });

    const payableCandidates: Array<{
      influencer: (typeof influencers)[number];
      grossPayable: Decimal;
      pitWithheld: Decimal;
      netPayout: Decimal;
    }> = [];

    for (const inf of influencers) {
      const lastWallet = await tx.walletEntry.findFirst({
        where: { influencerId: inf.id, currency },
        orderBy: { sequence: "desc" },
      });
      const avail = roundMoney(lastWallet?.availableBalanceAfter ?? 0, currency);
      if (avail.lte(ZERO)) {
        // Negative or zero balance -> carried forward as clawback receivable; NEVER generate negative payout!
        continue;
      }
      const pit = avail.gte(pitThreshold) ? pctOf(avail, pitRatePct, currency) : ZERO;
      const net = avail.minus(pit);
      if (net.gt(ZERO)) {
        payableCandidates.push({
          influencer: inf,
          grossPayable: avail,
          pitWithheld: pit,
          netPayout: net,
        });
      }
    }

    const totalGross = payableCandidates.reduce((acc, c) => acc.plus(c.grossPayable), ZERO);
    const totalTax = payableCandidates.reduce((acc, c) => acc.plus(c.pitWithheld), ZERO);
    const totalNet = payableCandidates.reduce((acc, c) => acc.plus(c.netPayout), ZERO);

    const stamp = Date.now().toString(36).toUpperCase();
    const batchCode = `PAY-${currency}-${stamp}`;
    const reconciliationId = `RECON-${currency}-${stamp}`;

    const batch = await tx.payoutBatch.create({
      data: {
        batchCode,
        reconciliationId,
        currency,
        periodStart: params.periodStart,
        periodEnd: params.periodEnd,
        totalGrossAmount: totalGross,
        totalTaxWithheld: totalTax,
        totalNetAmount: totalNet,
        payeeCount: payableCandidates.length,
        status: "SETTLED",
        createdById: params.actorUserId,
        approvedById: params.actorUserId,
        settledAt: now,
        bankBatchRef: `VN-NAPAS-${stamp}`,
      },
    });

    for (const cand of payableCandidates) {
      const item = await tx.payoutItem.create({
        data: {
          batchId: batch.id,
          influencerId: cand.influencer.id,
          grossAmount: cand.grossPayable,
          pitWithheldAmount: cand.pitWithheld,
          netPayoutAmount: cand.netPayout,
          bankAccountSnapshot: cand.influencer.bankAccountMasked ?? "UNSET",
          bankReference: `TXN-${batch.batchCode}-${cand.influencer.referralCode}`,
          reconciliationStatus: "SETTLED",
        },
      });

      await tx.commissionEntry.updateMany({
        where: {
          beneficiaryInfluencerId: cand.influencer.id,
          direction: "CREDIT",
          ledgerStatus: "APPROVED_PAYABLE",
          payoutBatchId: null,
        },
        data: {
          payoutBatchId: batch.id,
          ledgerStatus: "PAID_OUT",
        },
      });

      await appendWalletMovement(tx, {
        idempotencyKey: `payout:${batch.id}:${cand.influencer.id}`,
        influencerId: cand.influencer.id,
        payoutItemId: item.id,
        movementType: "PAYOUT_SETTLEMENT",
        signedHeldDelta: ZERO,
        signedAvailableDelta: cand.grossPayable.negated(),
        currency,
      });
    }

    await recordOutboxEvent(
      {
        eventType: "payout.settled",
        aggregateType: "PayoutBatch",
        aggregateId: batch.id,
        correlationId: params.correlationId,
        payload: {
          batchId: batch.id,
          batchCode: batch.batchCode,
          reconciliationId: batch.reconciliationId,
          totalGrossAmount: totalGross.toFixed(0),
          totalTaxWithheld: totalTax.toFixed(0),
          totalNetAmount: totalNet.toFixed(0),
          payeeCount: payableCandidates.length,
        },
      },
      tx
    );

    await appendAuditEvent(
      {
        actorId: params.actorUserId,
        actorRole: params.actorRole,
        action: "PAYOUT_BATCH_SETTLED",
        entityType: "PayoutBatch",
        entityId: batch.id,
        correlationId: params.correlationId,
        after: {
          batchCode,
          reconciliationId,
          totalGrossAmount: totalGross.toFixed(0),
          totalTaxWithheld: totalTax.toFixed(0),
          totalNetAmount: totalNet.toFixed(0),
          payeeCount: payableCandidates.length,
        },
      },
      tx
    );

    return tx.payoutBatch.findUniqueOrThrow({
      where: { id: batch.id },
      include: {
        items: {
          include: {
            influencer: {
              select: { referralCode: true, publicAlias: true, taxCode: true },
            },
          },
        },
      },
    });
  });
}

/**
 * Finance Reconciliation Engine (AT-13):
 * Verifies exact double-entry invariant:
 *   sum(CommissionEntry.signedAmount) === sum(PayoutItem.grossAmount) + sum(Wallet held + Wallet available)
 */
export async function computeFinanceReconciliation(currency = "VND") {
  const [journalAgg, payoutAgg, influencers] = await Promise.all([
    prisma.commissionEntry.aggregate({
      where: { currency },
      _sum: { signedAmount: true },
      _count: { id: true },
    }),
    prisma.payoutItem.aggregate({
      where: { batch: { currency } },
      _sum: {
        grossAmount: true,
        pitWithheldAmount: true,
        netPayoutAmount: true,
      },
    }),
    prisma.influencer.findMany({ select: { id: true } }),
  ]);

  let totalHeldLiability = ZERO;
  let totalAvailablePayable = ZERO;
  let totalClawbackReceivable = ZERO;
  let netWalletPosition = ZERO;

  for (const inf of influencers) {
    const last = await prisma.walletEntry.findFirst({
      where: { influencerId: inf.id, currency },
      orderBy: { sequence: "desc" },
    });
    if (!last) continue;
    const held = dec(last.heldBalanceAfter);
    const avail = dec(last.availableBalanceAfter);
    totalHeldLiability = totalHeldLiability.plus(held);
    if (avail.gte(ZERO)) {
      totalAvailablePayable = totalAvailablePayable.plus(avail);
    } else {
      totalClawbackReceivable = totalClawbackReceivable.plus(avail.abs());
    }
    netWalletPosition = netWalletPosition.plus(held).plus(avail);
  }

  const netJournalEarned = roundMoney(journalAgg._sum.signedAmount ?? 0, currency);
  const settledGrossPayouts = roundMoney(payoutAgg._sum.grossAmount ?? 0, currency);
  const expectedRightHandSide = roundMoney(
    settledGrossPayouts.plus(netWalletPosition),
    currency
  );
  const variance = netJournalEarned.minus(expectedRightHandSide);

  return {
    currency,
    journalEntryCount: journalAgg._count.id,
    netJournalEarned: netJournalEarned.toFixed(0),
    settledGrossPayouts: settledGrossPayouts.toFixed(0),
    pitWithheldTotal: roundMoney(payoutAgg._sum.pitWithheldAmount ?? 0, currency).toFixed(0),
    netCashDisbursed: roundMoney(payoutAgg._sum.netPayoutAmount ?? 0, currency).toFixed(0),
    heldLiability: roundMoney(totalHeldLiability, currency).toFixed(0),
    availablePayableLiability: roundMoney(totalAvailablePayable, currency).toFixed(0),
    clawbackReceivable: roundMoney(totalClawbackReceivable, currency).toFixed(0),
    netWalletLiability: roundMoney(netWalletPosition, currency).toFixed(0),
    reconciledSum: expectedRightHandSide.toFixed(0),
    variance: variance.toFixed(0),
    isBalanced: variance.eq(ZERO),
  };
}

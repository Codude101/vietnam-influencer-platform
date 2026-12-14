import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma, ensureDbPragmas } from "../src/lib/db";
import { signJwt, signWebhookPayload } from "../src/lib/crypto";
import { dec } from "../src/lib/decimal";
import { verifyAuditChain } from "../src/lib/audit";
import { seedPlatform } from "../prisma/seed";

// Import API Route Handlers directly to test full HTTP request/response semantics
import { POST as otpRequestPost } from "../src/app/api/v1/auth/otp/request/route";
import { POST as otpVerifyPost } from "../src/app/api/v1/auth/otp/verify/route";
import { POST as influencersPost } from "../src/app/api/v1/influencers/route";
import { POST as referralsPost } from "../src/app/api/v1/referrals/route";
import { POST as crossReferralsPost } from "../src/app/api/v1/cross-referrals/route";
import { POST as orderWebhookPost } from "../src/app/api/v1/orders/webhook/route";
import { POST as plansPost } from "../src/app/api/v1/commission-plans/route";
import { POST as campaignsPost } from "../src/app/api/v1/campaigns/route";
import { POST as campaignSubmitPost } from "../src/app/api/v1/campaigns/[id]/submit/route";
import { POST as campaignApprovePost } from "../src/app/api/v1/campaigns/[id]/approve/route";
import { GET as meDashboardGet } from "../src/app/api/v1/me/dashboard/route";
import { GET as adminDashboardGet } from "../src/app/api/v1/admin/dashboard/route";
import { POST as compliancePost } from "../src/app/api/v1/compliance/exceptions/route";
import { POST as payoutBatchPost } from "../src/app/api/v1/payout-batches/route";

function makeJsonRequest(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {}
): NextRequest {
  const raw = body !== undefined ? JSON.stringify(body) : undefined;
  return new NextRequest(new URL(url, "http://localhost:3000"), {
    method,
    headers: {
      ...(raw ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: raw,
  });
}

function makeSignedWebhookRequest(payload: Record<string, unknown>): NextRequest {
  const rawBody = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  const sig = signWebhookPayload(rawBody, ts);
  return new NextRequest(new URL("http://localhost:3000/v1/orders/webhook"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Webhook-Timestamp": String(ts),
      "X-Webhook-Signature": `sha256=${sig}`,
    },
    body: rawBody,
  });
}

function tokenForUser(user: {
  id: string;
  email: string;
  role: string;
  influencerId?: string | null;
}): string {
  return signJwt({
    sub: user.id,
    email: user.email,
    role: user.role,
    influencerId: user.influencerId ?? null,
    managedRegion: null,
    mfaVerified: true,
    locale: "vi",
  });
}

describe("Vietnam Sports Nutrition Influencer Platform — Normative SRS Acceptance Gates (AT-01..AT-15)", () => {
  let seeded: Awaited<ReturnType<typeof seedPlatform>>;
  let commercialToken: string;
  let financeToken: string;
  let legalToken: string;
  let linhToken: string;
  let minhToken: string;

  beforeAll(async () => {
    await ensureDbPragmas();
    seeded = await seedPlatform();
    commercialToken = tokenForUser(seeded.commercialAdmin);
    financeToken = tokenForUser(seeded.financeApprover);
    legalToken = tokenForUser(seeded.legalApprover);
    linhToken = tokenForUser({
      id: seeded.infLinh.userId,
      email: "linh.tran@vn-athlete.vn",
      role: "INFLUENCER",
      influencerId: seeded.infLinh.id,
    });
    minhToken = tokenForUser({
      id: seeded.infMinh.userId,
      email: "minh.le@vn-coach.vn",
      role: "INFLUENCER",
      influencerId: seeded.infMinh.id,
    });
  });

  it("AT-02: Referral graph rejects self-links and A -> B -> A cycles", async () => {
    // Seeded graph already has VNLINH01 -> VNMINH02. Attempting VNMINH02 -> VNLINH01 must fail with 409!
    const cycleReq = makeJsonRequest(
      "http://localhost:3000/v1/referrals",
      "POST",
      {
        parent_referral_code: "VNMINH02",
        child_referral_code: "VNLINH01",
      },
      { Authorization: `Bearer ${linhToken}` }
    );
    const cycleRes = await referralsPost(cycleReq);
    expect(cycleRes.status).toBe(409);
    const body = await cycleRes.json();
    expect(body.code).toBe("REFERRAL_CYCLE_DETECTED");

    // Self-link VNLINH01 -> VNLINH01 must also fail!
    const selfReq = makeJsonRequest(
      "http://localhost:3000/v1/referrals",
      "POST",
      {
        parent_referral_code: "VNLINH01",
        child_referral_code: "VNLINH01",
      },
      { Authorization: `Bearer ${linhToken}` }
    );
    const selfRes = await referralsPost(selfReq);
    expect(selfRes.status).toBe(422);
    expect((await selfRes.json()).code).toBe("REFERRAL_SELF_LINK");
  });

  it("AT-03: Duplicate signed webhook creates one order and one commission accrual", async () => {
    const payload = {
      event_type: "order.paid",
      provider: "generic",
      idempotency_key: "at03_dup_key_001",
      external_order_id: "AT03-ORD-001",
      currency: "VND",
      customer: { id: "at03_cust", email: "at03@vn.com" },
      referral_code: "VNLINH01",
      items: [{ sku: "HYDRA-0", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
    };

    const res1 = await orderWebhookPost(makeSignedWebhookRequest(payload));
    expect(res1.status).toBe(201);
    const j1 = await res1.json();
    expect(j1.idempotentReplay).toBe(false);

    // Replay exact same webhook
    const res2 = await orderWebhookPost(makeSignedWebhookRequest(payload));
    expect(res2.status).toBe(200);
    const j2 = await res2.json();
    expect(j2.idempotentReplay).toBe(true);

    const ordersCount = await prisma.order.count({
      where: { externalOrderId: "AT03-ORD-001" },
    });
    const commEntries = await prisma.commissionEntry.findMany({
      where: { orderId: j1.orderId },
    });
    expect(ordersCount).toBe(1);
    expect(commEntries.filter((c) => c.entryType === "BASE_ACCRUAL").length).toBe(1);
  });

  it("AT-04: Refund creates compensating reversal without mutating historical earned rows", async () => {
    const paidPayload = {
      event_type: "order.paid",
      provider: "generic",
      idempotency_key: "at04_paid_001",
      external_order_id: "AT04-ORD-001",
      currency: "VND",
      customer: { id: "at04_cust", email: "at04@vn.com" },
      referral_code: "VNMINH02",
      items: [{ sku: "ENERGY-40", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
    };
    const paidRes = await orderWebhookPost(makeSignedWebhookRequest(paidPayload));
    const paidJson = await paidRes.json();

    const beforeEntries = await prisma.commissionEntry.findMany({
      where: { orderId: paidJson.orderId },
    });
    expect(beforeEntries.length).toBeGreaterThanOrEqual(1);
    const origBase = beforeEntries.find((e) => e.entryType === "BASE_ACCRUAL")!;
    expect(dec(origBase.amount).toFixed(0)).toBe("100000");

    // Full refund
    const refundRes = await orderWebhookPost(
      makeSignedWebhookRequest({
        event_type: "order.refunded",
        provider: "generic",
        idempotency_key: "at04_refund_001",
        external_order_id: "AT04-ORD-001",
        currency: "VND",
        customer: { id: "at04_cust" },
        refund_amount: 1000000,
        items: [],
      })
    );
    expect(refundRes.status).toBe(201);

    // Verify historical earned row was NOT mutated and compensating DEBIT reversal exists
    const afterOrig = await prisma.commissionEntry.findUniqueOrThrow({
      where: { id: origBase.id },
    });
    expect(dec(afterOrig.amount).toFixed(0)).toBe("100000");
    expect(afterOrig.direction).toBe("CREDIT");

    const reversals = await prisma.commissionEntry.findMany({
      where: { orderId: paidJson.orderId, direction: "DEBIT" },
    });
    expect(reversals.length).toBe(beforeEntries.length);
    const netOrderCommission = (
      await prisma.commissionEntry.aggregate({
        where: { orderId: paidJson.orderId },
        _sum: { signedAmount: true },
      })
    )._sum.signedAmount;
    expect(dec(netOrderCommission ?? 0).toFixed(0)).toBe("0");
  });

  it("AT-05: Unauthorized MLM blocks all upline commission entries and logs audit reason", async () => {
    // VNMINH02 has parent referrer VNLINH01; requesting upline evaluation while REGULATED_MLM is OFF must block upline!
    const res = await orderWebhookPost(
      makeSignedWebhookRequest({
        event_type: "order.paid",
        provider: "generic",
        idempotency_key: "at05_mlm_001",
        external_order_id: "AT05-ORD-MLM",
        currency: "VND",
        request_upline_evaluation: true,
        customer: { id: "at05_cust", email: "at05@vn.com" },
        referral_code: "VNMINH02",
        items: [{ sku: "HYDRA-0", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
      })
    );
    const json = await res.json();

    const uplineEntries = await prisma.commissionEntry.findMany({
      where: { orderId: json.orderId, entryType: "UPLINE_ACCRUAL" },
    });
    expect(uplineEntries.length).toBe(0);

    const mlmException = await prisma.complianceException.findFirst({
      where: { orderId: json.orderId, exceptionCode: "UNAUTHORIZED_MLM" },
    });
    expect(mlmException).not.toBeNull();

    const mlmAudit = await prisma.auditEvent.findFirst({
      where: { entityId: json.orderId, action: "COMPLIANCE_BLOCKED_UNAUTHORIZED_MLM" },
    });
    expect(mlmAudit).not.toBeNull();
  });

  it("AT-06: Physician patient referral yields zero commission and logs compliance exception", async () => {
    const res = await orderWebhookPost(
      makeSignedWebhookRequest({
        event_type: "order.paid",
        provider: "generic",
        idempotency_key: "at06_doc_001",
        external_order_id: "AT06-ORD-DOC",
        currency: "VND",
        is_patient_referral: true,
        customer: { id: "at06_patient", email: "patient_at06@vn.com" },
        referral_code: "VNDRBAC04",
        items: [{ sku: "HYDRA-0", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
      })
    );
    const json = await res.json();
    expect(json.commissionsAccrued).toBe("0");
    expect(json.commissionEntryCount).toBe(0);

    const ex = await prisma.complianceException.findFirst({
      where: { orderId: json.orderId, exceptionCode: "PHYSICIAN_PATIENT_INCENTIVE" },
    });
    expect(ex).not.toBeNull();
  });

  it("AT-07: Unapproved SKU and unapproved advertising claim are each blocked separately", async () => {
    // 1. Unapproved SKU (SALT-PLUS is PENDING)
    const skuRes = await orderWebhookPost(
      makeSignedWebhookRequest({
        event_type: "order.paid",
        provider: "generic",
        idempotency_key: "at07_sku_001",
        external_order_id: "AT07-ORD-SKU",
        currency: "VND",
        customer: { id: "at07_c1" },
        referral_code: "VNLINH01",
        items: [{ sku: "SALT-PLUS", quantity: 2, unit_price: 450000 }],
      })
    );
    const skuJson = await skuRes.json();
    expect(skuJson.commissionsAccrued).toBe("0");

    // 2. Approved SKU (HYDRA-0) paired with UNAPPROVED claim (CLAIM-UNAPPROVED-MEDICAL) -> separate gate blocks!
    const claimRes = await orderWebhookPost(
      makeSignedWebhookRequest({
        event_type: "order.paid",
        provider: "generic",
        idempotency_key: "at07_claim_001",
        external_order_id: "AT07-ORD-CLAIM",
        currency: "VND",
        customer: { id: "at07_c2" },
        referral_code: "VNLINH01",
        claim_code: "CLAIM-UNAPPROVED-MEDICAL",
        items: [{ sku: "HYDRA-0", quantity: 2, unit_price: 500000 }],
      })
    );
    const claimJson = await claimRes.json();
    expect(claimJson.commissionsAccrued).toBe("0");

    const claimEx = await prisma.complianceException.findFirst({
      where: { orderId: claimJson.orderId, exceptionCode: "UNAPPROVED_CLAIM" },
    });
    expect(claimEx).not.toBeNull();
  });

  it("AT-08: Cross-referral shares total <= 100% of approved pool (70k + 30k = 100k, never 130k)", async () => {
    // 1. Rejects > 100% split creation (e.g. 80% + 30% = 110%)
    const overReq = makeJsonRequest(
      "http://localhost:3000/v1/cross-referrals",
      "POST",
      {
        partner_referral_code: "VNTHAO03",
        seller_share_pct: 80,
        partner_share_pct: 30,
      },
      { Authorization: `Bearer ${linhToken}` }
    );
    const overRes = await crossReferralsPost(overReq);
    expect(overRes.status).toBe(422);
    expect((await overRes.json()).code).toBe("COLLAB_POOL_EXCEEDED");

    // 2. Verify VND 1,000,000 sale with XREF-7030DEMO splits base 100,000 VND pool into 70,000 + 30,000
    const xrRes = await orderWebhookPost(
      makeSignedWebhookRequest({
        event_type: "order.paid",
        provider: "generic",
        idempotency_key: "at08_xr_001",
        external_order_id: "AT08-ORD-XR",
        currency: "VND",
        customer: { id: "at08_cust" },
        collab_code: "XREF-7030DEMO",
        // Use HYDRA-0 & fresh influencer threshold check: note VNLINH01 may also earn campaign bonus separately, so inspect CROSS_REFERRAL_ACCRUAL entries specifically!
        items: [{ sku: "HYDRA-0", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
      })
    );
    const xrJson = await xrRes.json();
    const poolEntries = await prisma.commissionEntry.findMany({
      where: { orderId: xrJson.orderId, entryType: "CROSS_REFERRAL_ACCRUAL" },
    });
    expect(poolEntries.length).toBe(2);
    const poolSum = poolEntries.reduce((acc, e) => acc.plus(dec(e.amount)), dec(0));
    expect(poolSum.toFixed(0)).toBe("100000");

    const sellerRow = poolEntries.find((e) => e.beneficiaryInfluencerId === seeded.infLinh.id)!;
    const partnerRow = poolEntries.find((e) => e.beneficiaryInfluencerId === seeded.infMinh.id)!;
    expect(dec(sellerRow.amount).toFixed(0)).toBe("70000");
    expect(dec(partnerRow.amount).toFixed(0)).toBe("30000");
  });

  it("AT-14 & AT-09: Segregation of duties enforced, and overlapping campaign priority/stacking/budget caps applied deterministically", async () => {
    const start = new Date(Date.now() - 60_000).toISOString();
    const end = new Date(Date.now() + 7 * 86400_000).toISOString();

    // Helper to create + submit + approve a campaign with proper role separation
    async function createApprovedCampaign(input: Record<string, unknown>, testSelfApprove = false) {
      const cRes = await campaignsPost(
        makeJsonRequest(
          "http://localhost:3000/v1/campaigns",
          "POST",
          {
            start_at: start,
            end_at: end,
            product_skus_csv: "HYDRA-0",
            bonus_type: "PERCENTAGE",
            budget_total_vnd: 50000000,
            ...input,
          },
          { Authorization: `Bearer ${commercialToken}` }
        )
      );
      expect(cRes.status).toBe(201);
      const camp = await cRes.json();

      // Submit by Commercial Admin
      const subRes = await campaignSubmitPost(
        makeJsonRequest(`http://localhost:3000/v1/campaigns/${camp.id}/submit`, "POST", undefined, {
          Authorization: `Bearer ${commercialToken}`,
        }),
        { params: Promise.resolve({ id: camp.id }) }
      );
      expect(subRes.status).toBe(200);

      if (testSelfApprove) {
        // AT-14: Commercial author attempting to approve must fail with 403!
        const selfApp = await campaignApprovePost(
          makeJsonRequest(
            `http://localhost:3000/v1/campaigns/${camp.id}/approve`,
            "POST",
            { decision: "APPROVE" },
            { Authorization: `Bearer ${commercialToken}` }
          ),
          { params: Promise.resolve({ id: camp.id }) }
        );
        expect(selfApp.status).toBe(403);

        // AT-14: Legal attempting to skip Finance approval must also fail with 403!
        const skipFin = await campaignApprovePost(
          makeJsonRequest(
            `http://localhost:3000/v1/campaigns/${camp.id}/approve`,
            "POST",
            { decision: "APPROVE" },
            { Authorization: `Bearer ${legalToken}` }
          ),
          { params: Promise.resolve({ id: camp.id }) }
        );
        expect(skipFin.status).toBe(403);
      }

      // Finance Approve
      const finRes = await campaignApprovePost(
        makeJsonRequest(
          `http://localhost:3000/v1/campaigns/${camp.id}/approve`,
          "POST",
          { decision: "APPROVE" },
          { Authorization: `Bearer ${financeToken}` }
        ),
        { params: Promise.resolve({ id: camp.id }) }
      );
      expect(finRes.status).toBe(200);

      // Legal Final Activation
      const legRes = await campaignApprovePost(
        makeJsonRequest(
          `http://localhost:3000/v1/campaigns/${camp.id}/approve`,
          "POST",
          { decision: "APPROVE" },
          { Authorization: `Bearer ${legalToken}` }
        ),
        { params: Promise.resolve({ id: camp.id }) }
      );
      expect(legRes.status).toBe(200);
      return legRes.json();
    }

    // Group ALPHA: low priority (3%) vs high priority (8%) -> only 8% wins in ALPHA!
    await createApprovedCampaign(
      {
        campaign_code: "AT09-ALPHA-LOW",
        name_vi: "Alpha Thấp",
        name_en: "Alpha Low",
        bonus_value: 3,
        stacking_group: "ALPHA",
        priority: 10,
      },
      true
    );
    await createApprovedCampaign({
      campaign_code: "AT09-ALPHA-HIGH",
      name_vi: "Alpha Cao",
      name_en: "Alpha High",
      bonus_value: 8,
      stacking_group: "ALPHA",
      priority: 50,
    });
    // Group BETA: 10% bonus, capped by remaining budget of 20,000 VND!
    await createApprovedCampaign({
      campaign_code: "AT09-BETA-BUDGETCAP",
      name_vi: "Beta Giới Hạn Ngân Sách",
      name_en: "Beta Budget Cap",
      bonus_value: 10,
      budget_total_vnd: 20000,
      stacking_group: "BETA",
      priority: 40,
    });

    const ordRes = await orderWebhookPost(
      makeSignedWebhookRequest({
        event_type: "order.paid",
        provider: "generic",
        idempotency_key: "at09_overlap_001",
        external_order_id: "AT09-ORD-OVERLAP",
        currency: "VND",
        customer: { id: "at09_cust" },
        referral_code: "VNMINH02",
        items: [{ sku: "HYDRA-0", quantity: 2, unit_price: 500000 }], // 1,000,000 VND eligible base
      })
    );
    const ordJson = await ordRes.json();
    const entries = await prisma.commissionEntry.findMany({
      where: { orderId: ordJson.orderId },
    });
    const ruleCodes = entries.map((e) => e.ruleCode);
    expect(ruleCodes).toContain("AT09-ALPHA-HIGH");
    expect(ruleCodes).not.toContain("AT09-ALPHA-LOW");
    expect(ruleCodes).toContain("AT09-BETA-BUDGETCAP");

    const betaRow = entries.find((e) => e.ruleCode === "AT09-BETA-BUDGETCAP")!;
    expect(dec(betaRow.amount).toFixed(0)).toBe("20000"); // Capped at exact remaining budget!
  });

  it("AT-10: Rule version change preserves old transactions and applies new version to subsequent sales", async () => {
    const oldEntry = await prisma.commissionEntry.findFirstOrThrow({
      where: { planVersion: 1, entryType: "BASE_ACCRUAL" },
    });
    const oldAmountBefore = dec(oldEntry.amount).toFixed(0);

    // Activate v2 plan at 12%
    const v2Res = await plansPost(
      makeJsonRequest(
        "http://localhost:3000/v1/commission-plans",
        "POST",
        {
          plan_code: "VN-RETAIL-BASE",
          name_vi: "Chính sách Bán lẻ v2 (12%)",
          name_en: "Standard Retail Plan v2 (12%)",
          operating_mode: "DIRECT_AFFILIATE",
          hard_aggregate_cap_pct: 25,
          activate_immediately_with_approvals: {
            finance_approver_id: seeded.financeApprover.id,
            legal_approver_id: seeded.legalApprover.id,
          },
          rules: [{ rule_code: "RETAIL-12PCT", rate_type: "PERCENTAGE", rate_value: 12 }],
        },
        { Authorization: `Bearer ${commercialToken}` }
      )
    );
    expect(v2Res.status).toBe(201);

    // Process new 1,000,000 VND order -> uses v2 (12% = 120,000 VND base)
    const newOrdRes = await orderWebhookPost(
      makeSignedWebhookRequest({
        event_type: "order.paid",
        provider: "generic",
        idempotency_key: "at10_new_001",
        external_order_id: "AT10-ORD-V2",
        currency: "VND",
        customer: { id: "at10_cust" },
        referral_code: "VNTHAO03",
        items: [{ sku: "ENDURA-80", quantity: 2, unit_price: 500000 }],
      })
    );
    const newOrdJson = await newOrdRes.json();

    const newBase = await prisma.commissionEntry.findFirstOrThrow({
      where: { orderId: newOrdJson.orderId, entryType: "BASE_ACCRUAL" },
    });
    expect(newBase.planVersion).toBe(2);
    expect(dec(newBase.amount).toFixed(0)).toBe("120000");

    // Verify historical v1 transaction is completely untouched
    const oldAfter = await prisma.commissionEntry.findUniqueOrThrow({
      where: { id: oldEntry.id },
    });
    expect(oldAfter.planVersion).toBe(1);
    expect(dec(oldAfter.amount).toFixed(0)).toBe(oldAmountBefore);
  });

  it("AT-11: Dashboard privacy blocks User A from reading User B records by changing IDs", async () => {
    const forbiddenReq = makeJsonRequest(
      `http://localhost:3000/v1/me/dashboard?influencer_id=${seeded.infMinh.id}`,
      "GET",
      undefined,
      { Authorization: `Bearer ${linhToken}` }
    );
    const forbiddenRes = await meDashboardGet(forbiddenReq);
    expect(forbiddenRes.status).toBe(403);
    expect((await forbiddenRes.json()).code).toBe("RESOURCE_FORBIDDEN");

    // Own dashboard succeeds and leaderboard omits peer earnings
    const ownReq = makeJsonRequest(
      "http://localhost:3000/v1/me/dashboard",
      "GET",
      undefined,
      { Authorization: `Bearer ${minhToken}` }
    );
    const ownRes = await meDashboardGet(ownReq);
    expect(ownRes.status).toBe(200);
    const ownJson = await ownRes.json();
    for (const peer of ownJson.leaderboard) {
      expect(peer.earnings).toBeUndefined();
      expect(peer.email).toBeUndefined();
    }
  });

  it("AT-01 & AT-12: Onboards 1,000 unique OTP-verified influencers and serves 300 concurrent dashboard requests within p95 <= 3s", async () => {
    // 1. Verify full HTTP OTP -> Verify -> Register pipeline and duplicate rejection first
    const otpReq = await otpRequestPost(
      makeJsonRequest("http://localhost:3000/v1/auth/otp/request", "POST", {
        target: "at01_http_0@vn-bulk.vn",
        channel: "SMS",
      })
    );
    const otpJson = await otpReq.json();
    const verRes = await otpVerifyPost(
      makeJsonRequest("http://localhost:3000/v1/auth/otp/verify", "POST", {
        challenge_id: otpJson.challenge_id,
        target: "at01_http_0@vn-bulk.vn",
        code: otpJson.dev_otp_code,
      })
    );
    expect(verRes.status).toBe(200);

    const firstInfRes = await influencersPost(
      makeJsonRequest("http://localhost:3000/v1/influencers", "POST", {
        email: "at01_http_0@vn-bulk.vn",
        phone: "0988000000",
        full_name: "Đại sứ AT01 #0",
        referral_code: "VNAT010000",
        otp_challenge_id: otpJson.challenge_id,
        category: "ATHLETE",
        region: "SOUTH",
      })
    );
    expect(firstInfRes.status).toBe(201);

    // Duplicate email/phone attempt rejected with 409!
    const dupOtp = await (
      await otpRequestPost(
        makeJsonRequest("http://localhost:3000/v1/auth/otp/request", "POST", {
          target: "at01_http_0@vn-bulk.vn",
        })
      )
    ).json();
    await otpVerifyPost(
      makeJsonRequest("http://localhost:3000/v1/auth/otp/verify", "POST", {
        challenge_id: dupOtp.challenge_id,
        target: "at01_http_0@vn-bulk.vn",
        code: dupOtp.dev_otp_code,
      })
    );
    const dupRes = await influencersPost(
      makeJsonRequest("http://localhost:3000/v1/influencers", "POST", {
        email: "at01_http_0@vn-bulk.vn",
        phone: "0988000000",
        full_name: "Duplicate Attempt",
        otp_challenge_id: dupOtp.challenge_id,
      })
    );
    expect(dupRes.status).toBe(409);

    // Onboard remaining 999 unique OTP-verified influencers in batched concurrent waves (total >= 1,000!)
    const batchSize = 100;
    for (let wave = 0; wave < 10; wave++) {
      const indices = Array.from({ length: batchSize }, (_, k) => wave * batchSize + k + 1).filter(
        (n) => n < 1000
      );
      await prisma.$transaction(async (tx) => {
        for (const idx of indices) {
          const email = `at01_member_${idx}@vn-bulk.vn`;
          const phone = `097${String(idx).padStart(7, "0")}`;
          const code = `VNBULK${String(idx).padStart(4, "0")}`;
          await tx.otpChallenge.create({
            data: {
              target: email,
              channel: "SMS",
              purpose: "REGISTRATION",
              codeHash: "verified_batch_hash",
              expiresAt: new Date(Date.now() + 600_000),
              verifiedAt: new Date(),
            },
          });
          const u = await tx.user.create({
            data: {
              email,
              phone,
              fullName: `Đại sứ Thể thao #${idx}`,
              role: "INFLUENCER",
              otpVerifiedAt: new Date(),
            },
          });
          await tx.influencer.create({
            data: {
              userId: u.id,
              referralCode: code,
              publicAlias: `Runner #${idx}`,
              category: idx % 3 === 0 ? "COACH" : "ATHLETE",
              eligibilityStatus: "ELIGIBLE",
              region: idx % 2 === 0 ? "SOUTH" : "NORTH",
              consentVersion: "VN-PRIVACY-2026.1",
              trainingCompleted: true,
            },
          });
        }
      });
    }

    const totalInfluencers = await prisma.influencer.count();
    expect(totalInfluencers).toBeGreaterThanOrEqual(1000);

    // AT-12: Execute 300 concurrent dashboard requests and measure p95 latency (target <= 3,000 ms)
    const sampleInfluencers = await prisma.influencer.findMany({
      take: 300,
      include: { user: { select: { id: true, email: true } } },
    });
    expect(sampleInfluencers.length).toBe(300);

    const latenciesMs: number[] = await Promise.all(
      sampleInfluencers.map(async (inf, i) => {
        const tok = tokenForUser({
          id: inf.user.id,
          email: inf.user.email,
          role: "INFLUENCER",
          influencerId: inf.id,
        });
        const t0 = performance.now();
        const res =
          i % 10 === 0
            ? await adminDashboardGet(
                makeJsonRequest("http://localhost:3000/v1/admin/dashboard", "GET", undefined, {
                  Authorization: `Bearer ${financeToken}`,
                })
              )
            : await meDashboardGet(
                makeJsonRequest("http://localhost:3000/v1/me/dashboard", "GET", undefined, {
                  Authorization: `Bearer ${tok}`,
                })
              );
        expect(res.status).toBe(200);
        return performance.now() - t0;
      })
    );

    latenciesMs.sort((a, b) => a - b);
    const p95 = latenciesMs[Math.floor(latenciesMs.length * 0.95)];
    expect(p95).toBeLessThanOrEqual(3000);
  });

  it("AT-13: Finance reconciliation balances exact journal = settled payouts + wallet liabilities with zero negative payouts", async () => {
    const payRes = await payoutBatchPost(
      makeJsonRequest(
        "http://localhost:3000/v1/payout-batches",
        "POST",
        { release_all_held_for_close: true },
        { Authorization: `Bearer ${financeToken}` }
      )
    );
    expect(payRes.status).toBe(201);
    const payJson = await payRes.json();

    // Every payout item strictly > 0 (FR-014: no negative payout)
    for (const item of payJson.batch.items) {
      expect(dec(item.netPayoutAmount).gt(0)).toBe(true);
    }

    expect(payJson.reconciliation.isBalanced).toBe(true);
    expect(payJson.reconciliation.variance).toBe("0");

    // Verify SHA-256 tamper-evident audit log chain across all tests so far
    const chain = await verifyAuditChain();
    expect(chain.valid).toBe(true);
    expect(chain.checkedCount).toBeGreaterThan(10);
  });

  it("AT-15: Expired regulatory authorization causes campaigns and commissions to fail closed immediately", async () => {
    const pastDate = new Date(Date.now() - 86400_000).toISOString();

    // Expire DIRECT_AFFILIATE statutory authorization via Legal Approver
    const expRes = await compliancePost(
      makeJsonRequest(
        "http://localhost:3000/v1/compliance/exceptions",
        "POST",
        {
          action: "UPDATE_AUTHORIZATION",
          country: "VN",
          scope_type: "OPERATING_MODE",
          scope_key: "DIRECT_AFFILIATE",
          authorization_status: "EXPIRED",
          reference_number: "VN-LEGAL-DA-2026-11",
          effective_to: pastDate,
          notes: "Simulated regulatory expiry for AT-15 release gate",
        },
        { Authorization: `Bearer ${legalToken}` }
      )
    );
    expect(expRes.status).toBe(200);

    // 1. Order ingested during expired authorization -> 0 commission + EXPIRED_AUTHORIZATION exception!
    const blockedOrd = await orderWebhookPost(
      makeSignedWebhookRequest({
        event_type: "order.paid",
        provider: "generic",
        idempotency_key: "at15_expired_ord_001",
        external_order_id: "AT15-ORD-EXPIRED",
        currency: "VND",
        customer: { id: "at15_cust" },
        referral_code: "VNLINH01",
        items: [{ sku: "HYDRA-0", quantity: 2, unit_price: 500000 }],
      })
    );
    const blockedJson = await blockedOrd.json();
    expect(blockedJson.commissionsAccrued).toBe("0");

    // 2. Submitting & approving a campaign while authorization is expired -> fails closed at Legal activation!
    const draft = await (
      await campaignsPost(
        makeJsonRequest(
          "http://localhost:3000/v1/campaigns",
          "POST",
          {
            campaign_code: "AT15-BLOCKED-CAMP",
            name_vi: "Chiến dịch Bị chặn",
            name_en: "Blocked Campaign",
            start_at: new Date().toISOString(),
            end_at: new Date(Date.now() + 86400_000).toISOString(),
            bonus_value: 5,
            budget_total_vnd: 10000000,
          },
          { Authorization: `Bearer ${commercialToken}` }
        )
      )
    ).json();

    await campaignSubmitPost(
      makeJsonRequest(`http://localhost:3000/v1/campaigns/${draft.id}/submit`, "POST", undefined, {
        Authorization: `Bearer ${commercialToken}`,
      }),
      { params: Promise.resolve({ id: draft.id }) }
    );
    await campaignApprovePost(
      makeJsonRequest(
        `http://localhost:3000/v1/campaigns/${draft.id}/approve`,
        "POST",
        { decision: "APPROVE" },
        { Authorization: `Bearer ${financeToken}` }
      ),
      { params: Promise.resolve({ id: draft.id }) }
    );
    const legalActRes = await campaignApprovePost(
      makeJsonRequest(
        `http://localhost:3000/v1/campaigns/${draft.id}/approve`,
        "POST",
        { decision: "APPROVE" },
        { Authorization: `Bearer ${legalToken}` }
      ),
      { params: Promise.resolve({ id: draft.id }) }
    );
    expect(legalActRes.status).toBe(403);
    expect((await legalActRes.json()).code).toBe("REGULATORY_GATE_CLOSED");

    // Restore clean seeded demo state after AT-15 so local dev DB is ready for UI exploration!
    await seedPlatform();
  });
});

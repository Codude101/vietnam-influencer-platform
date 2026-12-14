"use client";

import QRCode from "qrcode";
import { dec, Decimal, HUNDRED, maxDec, minDec, pctOf, roundMoney, ZERO } from "./decimal";
import { maskEmail, maskPhone, type Role } from "./auth-helpers-client";

const STORAGE_KEY = "vn_influencer_platform_demo_state_v1";

async function sha256Browser(message: string): Promise<string> {
  if (typeof globalThis.crypto?.subtle !== "undefined") {
    const data = new TextEncoder().encode(message);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Fallback deterministic hex hash
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < message.length; i++) {
    const ch = message.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (
    (h2 >>> 0).toString(16).padStart(8, "0") +
    (h1 >>> 0).toString(16).padStart(8, "0")
  ).repeat(4);
}

function uid(prefix = "id"): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

interface DemoState {
  activeUserId: string;
  users: Array<Record<string, any>>;
  influencers: Array<Record<string, any>>;
  otpChallenges: Array<Record<string, any>>;
  referralEdges: Array<Record<string, any>>;
  collabs: Array<Record<string, any>>;
  authorizations: Array<Record<string, any>>;
  killSwitches: Array<Record<string, any>>;
  products: Array<Record<string, any>>;
  plans: Array<Record<string, any>>;
  campaigns: Array<Record<string, any>>;
  orders: Array<Record<string, any>>;
  commissions: Array<Record<string, any>>;
  wallets: Record<string, { held: string; available: string }>;
  payoutBatches: Array<Record<string, any>>;
  exceptions: Array<Record<string, any>>;
  auditLogs: Array<Record<string, any>>;
}

async function createInitialSeedState(): Promise<DemoState> {
  const nowIso = new Date().toISOString();
  const pastIso = new Date(Date.now() - 30 * 86400_000).toISOString();
  const futureIso = new Date(Date.now() + 365 * 86400_000).toISOString();

  const commercialId = "00000000-0000-4000-8000-000000000001";
  const financeId = "00000000-0000-4000-8000-000000000002";
  const legalId = "00000000-0000-4000-8000-000000000003";
  const regionalId = "00000000-0000-4000-8000-000000000004";
  const supportId = "00000000-0000-4000-8000-000000000005";
  const sysAdminId = "00000000-0000-4000-8000-000000000006";
  const auditorId = "00000000-0000-4000-8000-000000000007";

  const uLinhId = "00000000-0000-4000-8000-000000000011";
  const uMinhId = "00000000-0000-4000-8000-000000000012";
  const uThaoId = "00000000-0000-4000-8000-000000000013";
  const uDocId = "00000000-0000-4000-8000-000000000014";

  const infLinhId = "00000000-0000-4000-9000-000000000011";
  const infMinhId = "00000000-0000-4000-9000-000000000012";
  const infThaoId = "00000000-0000-4000-9000-000000000013";
  const infDocId = "00000000-0000-4000-9000-000000000014";

  const state: DemoState = {
    activeUserId: financeId,
    users: [
      { id: financeId, email: "finance@vn-nutrition.vn", phone: "0901000002", fullName: "Vũ Thị Lan (Finance Approver)", role: "FINANCE_APPROVER", mfaVerified: true, locale: "vi", managedRegion: null },
      { id: commercialId, email: "commercial@vn-nutrition.vn", phone: "0901000001", fullName: "Đặng Hoàng Nam (Commercial Admin)", role: "COMMERCIAL_ADMIN", mfaVerified: true, locale: "vi", managedRegion: null },
      { id: legalId, email: "legal@vn-nutrition.vn", phone: "0901000003", fullName: "LS. Nguyễn Thu Hà (Legal & Regulatory)", role: "LEGAL_APPROVER", mfaVerified: true, locale: "vi", managedRegion: null },
      { id: regionalId, email: "regional.south@vn-nutrition.vn", phone: "0901000004", fullName: "Trương Quốc Bảo (South Regional Mgr)", role: "REGIONAL_MANAGER", mfaVerified: true, locale: "vi", managedRegion: "SOUTH" },
      { id: supportId, email: "support@vn-nutrition.vn", phone: "0901000005", fullName: "Phan Thanh Tâm (Customer Support)", role: "SUPPORT", mfaVerified: false, locale: "vi", managedRegion: null },
      { id: sysAdminId, email: "sysadmin@vn-nutrition.vn", phone: "0901000006", fullName: "Hoàng Minh Tuấn (System Admin)", role: "SYSTEM_ADMIN", mfaVerified: true, locale: "vi", managedRegion: null },
      { id: auditorId, email: "auditor@vn-nutrition.vn", phone: "0901000007", fullName: "Bùi Khánh Duy (Internal Auditor)", role: "AUDITOR", mfaVerified: true, locale: "vi", managedRegion: null },
      { id: uLinhId, email: "linh.tran@vn-athlete.vn", phone: "0909111001", fullName: "Trần Mỹ Linh", role: "INFLUENCER", mfaVerified: false, locale: "vi", managedRegion: null },
      { id: uMinhId, email: "minh.le@vn-coach.vn", phone: "0909111002", fullName: "Lê Quang Minh", role: "INFLUENCER", mfaVerified: false, locale: "vi", managedRegion: null },
      { id: uThaoId, email: "thao.pham@vn-fitness.vn", phone: "0909111003", fullName: "Phạm Thu Thảo", role: "INFLUENCER", mfaVerified: false, locale: "vi", managedRegion: null },
      { id: uDocId, email: "bs.bac@vn-clinic.vn", phone: "0909111004", fullName: "BS. Hoàng Quốc Bắc", role: "INFLUENCER", mfaVerified: false, locale: "vi", managedRegion: null },
    ],
    influencers: [
      {
        id: infLinhId,
        userId: uLinhId,
        referralCode: "VNLINH01",
        publicAlias: "Linh Marathon HCMC",
        rankingOptIn: true,
        category: "ATHLETE",
        eligibilityStatus: "ELIGIBLE",
        region: "SOUTH",
        province: "TP. Hồ Chí Minh",
        contractVersion: "VN-PARTICIPANT-2026.1",
        bankName: "Vietcombank",
        bankAccountMasked: "VCB-****-NH01",
        taxCode: "8400391821",
        linkClicks: 420,
        trainingCompleted: true,
        credentials: [],
        createdAt: pastIso,
      },
      {
        id: infMinhId,
        userId: uMinhId,
        referralCode: "VNMINH02",
        publicAlias: "Coach Minh Hanoi",
        rankingOptIn: true,
        category: "COACH",
        eligibilityStatus: "ELIGIBLE",
        region: "NORTH",
        province: "Hà Nội",
        contractVersion: "VN-PARTICIPANT-2026.1",
        bankName: "Techcombank",
        bankAccountMasked: "TCB-****-NH02",
        taxCode: "8400552910",
        linkClicks: 310,
        trainingCompleted: true,
        credentials: [],
        createdAt: pastIso,
      },
      {
        id: infThaoId,
        userId: uThaoId,
        referralCode: "VNTHAO03",
        publicAlias: "Thảo Triathlete ĐN",
        rankingOptIn: true,
        category: "FITNESS_CREATOR",
        eligibilityStatus: "ELIGIBLE",
        region: "CENTRAL",
        province: "Đà Nẵng",
        contractVersion: "VN-PARTICIPANT-2026.1",
        bankName: "ACB",
        bankAccountMasked: "ACB-****-AO03",
        taxCode: "8400778123",
        linkClicks: 245,
        trainingCompleted: true,
        credentials: [],
        createdAt: pastIso,
      },
      {
        id: infDocId,
        userId: uDocId,
        referralCode: "VNDRBAC04",
        publicAlias: "Dr. Bắc Sports Med",
        rankingOptIn: true,
        category: "PHYSICIAN",
        eligibilityStatus: "ELIGIBLE",
        region: "SOUTH",
        province: "TP. Hồ Chí Minh",
        contractVersion: "VN-PARTICIPANT-2026.1",
        bankName: "VietinBank",
        bankAccountMasked: "CTG-****-AC04",
        taxCode: "8400991044",
        linkClicks: 50,
        trainingCompleted: true,
        credentials: [
          {
            id: uid("cred"),
            credentialType: "MEDICAL_LICENSE",
            licenseNumber: "CCHN-BYT-098877",
            verificationStatus: "VERIFIED",
            patientIncentiveBlocked: true,
            expiresAt: futureIso,
          },
        ],
        createdAt: pastIso,
      },
    ],
    otpChallenges: [],
    referralEdges: [
      {
        id: uid("edge"),
        parentInfluencerId: infLinhId,
        childInfluencerId: infMinhId,
        status: "ACTIVE",
        effectiveFrom: pastIso,
      },
    ],
    collabs: [
      {
        id: "00000000-0000-4000-9500-000000000001",
        collabCode: "XREF-7030DEMO",
        sellerInfluencerId: infLinhId,
        partnerInfluencerId: infMinhId,
        sellerSharePct: 70,
        partnerSharePct: 30,
        status: "ACTIVE",
        validFrom: pastIso,
        expiresAt: futureIso,
      },
    ],
    authorizations: [
      { id: uid("auth"), country: "VN", scopeType: "COUNTRY", scopeKey: "VN", decreeReference: "Vietnam E-Commerce & Food Safety Baseline", referenceNumber: "VN-MOIT-2026-001", authorizationStatus: "APPROVED", effectiveFrom: pastIso, effectiveTo: futureIso },
      { id: uid("auth"), country: "VN", scopeType: "OPERATING_MODE", scopeKey: "DIRECT_AFFILIATE", decreeReference: "Commercial Law Retail Affiliate Opinion", referenceNumber: "VN-LEGAL-DA-2026-11", authorizationStatus: "APPROVED", effectiveFrom: pastIso, effectiveTo: futureIso },
      { id: uid("auth"), country: "VN", scopeType: "OPERATING_MODE", scopeKey: "CROSS_REFERRAL", decreeReference: "Single-Pool Collaboration Split Policy", referenceNumber: "VN-LEGAL-XR-2026-12", authorizationStatus: "APPROVED", effectiveFrom: pastIso, effectiveTo: futureIso },
      { id: uid("auth"), country: "VN", scopeType: "OPERATING_MODE", scopeKey: "REGULATED_MLM", decreeReference: "Decree 137/2026/ND-CP (Effective 1 July 2026)", referenceNumber: "UNISSUED-MLM-GATE-CLOSED", authorizationStatus: "PENDING", effectiveFrom: futureIso, effectiveTo: null },
    ],
    killSwitches: [
      { id: uid("ks"), targetType: "OPERATING_MODE", targetKey: "REGULATED_MLM", isBlocked: true, reason: "Default fail-closed lock per Decree 137/2026/ND-CP" },
      { id: uid("ks"), targetType: "FEATURE", targetKey: "PAYOUTS", isBlocked: false, reason: "Finance batch export operational" },
      { id: uid("ks"), targetType: "GEOGRAPHY", targetKey: "VN", isBlocked: false, reason: "Vietnam primary market operational" },
    ],
    products: [
      {
        id: "prod-hydra-0",
        sku: "HYDRA-0",
        nameVi: "HYDRA 0 Bột Điện Giải Không Đường (Hộp 20 gói)",
        nameEn: "HYDRA 0 Zero-Sugar Hydration Powder Sachet (20-pack)",
        format: "POWDER_SACHET",
        legalClassification: "SUPPLEMENTED_FOOD",
        declarationDocId: "ATTP-BCB-2026-HYDRA0",
        authorizationStatus: "APPROVED",
        commercialActive: true,
        unitPriceVnd: "500000",
        cogsVnd: "165000",
        claims: [
          {
            id: "cl-1",
            claimCode: "CLAIM-HYDRA-01",
            approvedText: "Bổ sung điện giải natri, kali và magie cho người tập luyện thể thao, 0g đường.",
            approvedTextEn: "Replenishes sodium, potassium, and magnesium electrolytes during exercise with 0g sugar.",
            approvalStatus: "APPROVED",
            publicationStatus: "PUBLISHED",
          },
          {
            id: "cl-2",
            claimCode: "CLAIM-UNAPPROVED-MEDICAL",
            approvedText: "Điều trị mất nước lâm sàng (CHƯA DUYỆT - CẤM DÙNG)",
            approvedTextEn: "Treats clinical dehydration (UNAPPROVED - BLOCKED)",
            approvalStatus: "DRAFT",
            publicationStatus: "BLOCKED",
          },
        ],
      },
      {
        id: "prod-energy-40",
        sku: "ENERGY-40",
        nameVi: "ENERGY 40 Bột Năng Lượng 40g Carb Kép (Hộp 15 gói)",
        nameEn: "ENERGY 40 Dual-Source 40g Carb Powder Sachet (15-pack)",
        format: "POWDER_SACHET",
        legalClassification: "SUPPLEMENTED_FOOD",
        declarationDocId: "ATTP-BCB-2026-ENERGY40",
        authorizationStatus: "APPROVED",
        commercialActive: true,
        unitPriceVnd: "500000",
        cogsVnd: "175000",
        claims: [
          {
            id: "cl-3",
            claimCode: "CLAIM-ENERGY-01",
            approvedText: "Cung cấp 40g carbohydrate mỗi khẩu phần hỗ trợ duy trì năng lượng bền bỉ.",
            approvedTextEn: "Delivers 40g dual-source carbohydrates per serving to sustain endurance workouts.",
            approvalStatus: "APPROVED",
            publicationStatus: "PUBLISHED",
          },
        ],
      },
      {
        id: "prod-endura-80",
        sku: "ENDURA-80",
        nameVi: "ENDURA 80 Gel Năng Lượng Cao Cấp (Hộp 12 gói)",
        nameEn: "ENDURA 80 High-Carb Endurance Gel (12-pack)",
        format: "GEL",
        legalClassification: "HEALTH_PROTECTION_FOOD",
        declarationDocId: "ATTP-DKSP-2026-ENDURA80",
        authorizationStatus: "APPROVED",
        commercialActive: true,
        unitPriceVnd: "500000",
        cogsVnd: "180000",
        claims: [
          {
            id: "cl-4",
            claimCode: "CLAIM-ENDURA-01",
            approvedText: "Hỗ trợ bổ sung năng lượng nhanh cho vận động viên chạy bộ đường dài và ba môn phối hợp.",
            approvedTextEn: "Fast-absorbing energy support formulated for marathoners and triathletes.",
            approvalStatus: "APPROVED",
            publicationStatus: "PUBLISHED",
          },
        ],
      },
      {
        id: "prod-salt-plus",
        sku: "SALT-PLUS",
        nameVi: "SALT+ Gel Muối Khoáng Cường Độ Cao (Đang chờ hồ sơ ATTP)",
        nameEn: "SALT+ High-Sodium Electrolyte Gel (Pending Regulatory Sign-Off)",
        format: "GEL",
        legalClassification: "UNVERIFIED",
        declarationDocId: null,
        authorizationStatus: "PENDING",
        commercialActive: false,
        unitPriceVnd: "450000",
        cogsVnd: "150000",
        claims: [],
      },
    ],
    plans: [
      {
        id: "00000000-0000-4000-9600-000000000001",
        planCode: "VN-RETAIL-BASE",
        version: 1,
        nameVi: "Chính sách Hoa hồng Bán lẻ Tiêu chuẩn v1 (10%)",
        nameEn: "Standard Retail Affiliate Plan v1 (10%)",
        operatingMode: "DIRECT_AFFILIATE",
        approvalState: "ACTIVE",
        ratePct: 10,
        hardAggregateCapPct: 25,
        uplineRatePct: 0,
      },
    ],
    campaigns: [
      {
        id: "00000000-0000-4000-9700-000000000001",
        campaignCode: "CAMP-MARATHON-2026",
        version: 1,
        nameVi: "Chiến dịch Mùa Giải Marathon (+5% cho đơn từ 1.5M VND)",
        nameEn: "Marathon Season Boost (+5% above 1.5M VND cumulative)",
        productSkusCsv: "HYDRA-0,ENERGY-40,ENDURA-80",
        minNetSalesThresholdVnd: "1500000",
        bonusType: "PERCENTAGE",
        bonusValue: "5",
        budgetTotalVnd: "100000000",
        budgetReservedVnd: "0",
        hardAggregateCapPct: "25",
        stackingGroup: "SEASONAL",
        isExclusive: false,
        priority: 20,
        approvalState: "ACTIVE",
        createdById: commercialId,
        financeApproverId: financeId,
        legalApproverId: legalId,
        endAt: futureIso,
      },
      {
        id: "00000000-0000-4000-9700-000000000002",
        campaignCode: "CAMP-DALAT-TRAIL",
        version: 1,
        nameVi: "Thưởng Giải Chạy Đà Lạt Ultra Trail (+4%)",
        nameEn: "Da Lat Ultra Trail Campaign (+4%)",
        productSkusCsv: "ENDURA-80",
        minNetSalesThresholdVnd: "0",
        bonusType: "PERCENTAGE",
        bonusValue: "4",
        budgetTotalVnd: "40000000",
        budgetReservedVnd: "0",
        hardAggregateCapPct: "25",
        stackingGroup: "TRAIL",
        isExclusive: false,
        priority: 15,
        approvalState: "SUBMITTED",
        createdById: commercialId,
        financeApproverId: null,
        legalApproverId: null,
        endAt: futureIso,
      },
    ],
    orders: [],
    commissions: [],
    wallets: {},
    payoutBatches: [],
    exceptions: [],
    auditLogs: [],
  };

  await appendDemoAudit(state, "LEGAL_APPROVER", "PLATFORM_BASELINE_INITIALIZED", "System", "VN", "Seeded 4 SKUs, RBAC roles, and Decree 137/2026 MLM gate OFF");

  // Seed realistic initial orders & payout batch through the same engine
  await ingestDemoOrder(state, {
    event_type: "order.paid",
    idempotency_key: "seed_1",
    external_order_id: "VN-ORD-10001",
    customer: { id: "cust_01", email: "khach1@gmail.com" },
    referral_code: "VNLINH01",
    claim_code: "CLAIM-HYDRA-01",
    items: [{ sku: "HYDRA-0", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
  });
  await ingestDemoOrder(state, {
    event_type: "order.paid",
    idempotency_key: "seed_2",
    external_order_id: "VN-ORD-10002",
    customer: { id: "cust_02", email: "khach2@gmail.com" },
    collab_code: "XREF-7030DEMO",
    claim_code: "CLAIM-ENDURA-01",
    items: [{ sku: "ENDURA-80", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
  });
  await ingestDemoOrder(state, {
    event_type: "order.paid",
    idempotency_key: "seed_3",
    external_order_id: "VN-ORD-10003",
    customer: { id: "cust_01", email: "khach1@gmail.com" },
    referral_code: "VNTHAO03",
    claim_code: "CLAIM-ENERGY-01",
    items: [{ sku: "ENERGY-40", quantity: 3, unit_price: 500000, discount_amount: 0, vat_amount: 120000 }],
  });
  await ingestDemoOrder(state, {
    event_type: "order.refunded",
    idempotency_key: "seed_3_ref",
    external_order_id: "VN-ORD-10003",
    customer: { id: "cust_01" },
    refund_amount: 500000,
    items: [],
  });
  await ingestDemoOrder(state, {
    event_type: "order.paid",
    idempotency_key: "seed_4_doc",
    external_order_id: "VN-ORD-10004-MED",
    is_patient_referral: true,
    customer: { id: "patient_99" },
    referral_code: "VNDRBAC04",
    items: [{ sku: "HYDRA-0", quantity: 1, unit_price: 500000, discount_amount: 0, vat_amount: 40000 }],
  });
  await settleDemoPayoutBatch(state, financeId, nowIso);
  await ingestDemoOrder(state, {
    event_type: "order.paid",
    idempotency_key: "seed_5",
    external_order_id: "VN-ORD-10005",
    customer: { id: "cust_05", email: "runner5@gmail.com" },
    referral_code: "VNLINH01",
    items: [{ sku: "ENERGY-40", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
  });

  return state;
}

async function appendDemoAudit(
  state: DemoState,
  actorRole: string,
  action: string,
  entityType: string,
  entityId: string,
  reason?: string
) {
  const sequence = state.auditLogs.length + 1;
  const prevEntryHash = state.auditLogs[state.auditLogs.length - 1]?.entryHash ?? "GENESIS";
  const createdAt = new Date().toISOString();
  const entryHash = await sha256Browser(
    `${sequence}|${prevEntryHash}|${actorRole}|${action}|${entityType}|${entityId}|${createdAt}`
  );
  state.auditLogs.push({
    id: uid("aud"),
    sequence,
    actorRole,
    actorId: state.activeUserId,
    action,
    entityType,
    entityId,
    correlationId: `corr_${sequence}`,
    prevEntryHash,
    entryHash,
    reason: reason ?? null,
    createdAt,
  });
}

function getWallet(state: DemoState, infId: string) {
  if (!state.wallets[infId]) {
    state.wallets[infId] = { held: "0", available: "0" };
  }
  return state.wallets[infId];
}

function matchesSkuCsv(csv: string, sku: string): boolean {
  if (!csv || csv.trim() === "*") return true;
  return csv
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .includes(sku.toUpperCase());
}

function evaluateDemoOrder(state: DemoState, raw: Record<string, any>) {
  const trace: string[] = ["Step 1-2: Event authenticated and order payload normalized"];
  const complianceBlocks: Array<Record<string, any>> = [];
  const capsApplied: string[] = [];

  const items = Array.isArray(raw.items) ? raw.items : [];
  let grossTotal = ZERO;
  let gatedBase = ZERO;
  let allEligibleBase = ZERO;

  const vnBlocked = state.killSwitches.some(
    (k) => k.isBlocked && k.targetType === "GEOGRAPHY" && k.targetKey === "VN"
  );
  if (vnBlocked) {
    complianceBlocks.push({
      exceptionCode: "RUNTIME_KILL_SWITCH",
      severity: "CRITICAL",
      summary: "Runtime kill-switch active for GEOGRAPHY:VN",
    });
  }

  for (const it of items) {
    const qty = Number(it.quantity ?? 1);
    const unit = dec(it.unit_price ?? 0);
    const disc = dec(it.discount_amount ?? 0);
    const gross = unit.mul(qty);
    const net = maxDec(ZERO, gross.minus(disc));
    grossTotal = grossTotal.plus(gross);
    allEligibleBase = allEligibleBase.plus(net);

    const prod = state.products.find((p) => p.sku === it.sku);
    const skuBlocked = state.killSwitches.some(
      (k) => k.isBlocked && k.targetType === "SKU" && k.targetKey === it.sku
    );
    const claimCode = it.claim_code ?? raw.claim_code;
    const claimObj = claimCode
      ? (prod?.claims ?? []).find((c: any) => c.claimCode === claimCode)
      : null;

    if (skuBlocked) {
      complianceBlocks.push({
        exceptionCode: "RUNTIME_KILL_SWITCH",
        severity: "HIGH",
        sku: it.sku,
        summary: `Runtime kill-switch active for SKU:${it.sku}`,
      });
      trace.push(`Step 3 (SKU Kill-Switch): BLOCKED ${it.sku}`);
    } else if (!prod || prod.authorizationStatus !== "APPROVED" || !prod.commercialActive) {
      complianceBlocks.push({
        exceptionCode: "UNAPPROVED_SKU",
        severity: "HIGH",
        sku: it.sku,
        summary: `SKU ${it.sku} failed regulatory gate (status=${prod?.authorizationStatus ?? "UNKNOWN"})`,
      });
      trace.push(`Step 3 (Product Gate): BLOCKED SKU ${it.sku} — pending/unapproved`);
    } else if (
      claimCode &&
      (!claimObj || claimObj.approvalStatus !== "APPROVED" || claimObj.publicationStatus !== "PUBLISHED")
    ) {
      complianceBlocks.push({
        exceptionCode: "UNAPPROVED_CLAIM",
        severity: "HIGH",
        sku: it.sku,
        claimCode,
        summary: `Advertising claim ${claimCode} is unapproved or blocked`,
      });
      trace.push(`Step 3 (Claim Gate): BLOCKED unapproved claim ${claimCode}`);
    } else {
      gatedBase = gatedBase.plus(net);
      trace.push(`Step 3 (Product/Claim Gate): PASSED SKU ${it.sku}, eligible_net=${net.toFixed(0)} VND`);
    }
  }

  const plan = state.plans[0];
  if (vnBlocked || gatedBase.lte(ZERO)) {
    return {
      grossItemsAmount: grossTotal.toFixed(0),
      eligibleNetAmount: allEligibleBase.toFixed(0),
      attributions: [],
      lines: [],
      totalCommissionAmount: "0",
      capsApplied,
      complianceBlocks,
      evaluationTrace: trace,
    };
  }

  const collab = raw.collab_code
    ? state.collabs.find((c) => c.collabCode === raw.collab_code && c.status === "ACTIVE")
    : null;
  const seller = collab
    ? state.influencers.find((i) => i.id === collab.sellerInfluencerId)
    : state.influencers.find((i) => i.referralCode === raw.referral_code);

  if (!seller) {
    trace.push("Step 4: No matching eligible influencer referral/collab code.");
    return {
      grossItemsAmount: grossTotal.toFixed(0),
      eligibleNetAmount: allEligibleBase.toFixed(0),
      attributions: [],
      lines: [],
      totalCommissionAmount: "0",
      capsApplied,
      complianceBlocks,
      evaluationTrace: trace,
    };
  }

  const sellerUser = state.users.find((u) => u.id === seller.userId);
  if (
    raw.customer?.email &&
    sellerUser?.email &&
    String(raw.customer.email).toLowerCase() === String(sellerUser.email).toLowerCase()
  ) {
    complianceBlocks.push({
      exceptionCode: "SELF_PURCHASE",
      severity: "HIGH",
      influencerId: seller.id,
      summary: `Self-purchase manipulation blocked for ${seller.referralCode}`,
    });
    trace.push(`Step 4: BLOCKED self-purchase for ${seller.referralCode}`);
    return {
      grossItemsAmount: grossTotal.toFixed(0),
      eligibleNetAmount: allEligibleBase.toFixed(0),
      attributions: [],
      lines: [],
      totalCommissionAmount: "0",
      capsApplied,
      complianceBlocks,
      evaluationTrace: trace,
    };
  }

  if (seller.category === "PHYSICIAN") {
    complianceBlocks.push({
      exceptionCode: "PHYSICIAN_PATIENT_INCENTIVE",
      severity: "CRITICAL",
      influencerId: seller.id,
      summary: raw.is_patient_referral
        ? "Physician patient-referral commissions are strictly prohibited (Law 15/2023/QH15)"
        : "Physician commercial incentives are disabled by default under compliance policy",
    });
    trace.push(`Step 5 (Professional Gate): BLOCKED physician incentive (${seller.referralCode})`);
    return {
      grossItemsAmount: grossTotal.toFixed(0),
      eligibleNetAmount: allEligibleBase.toFixed(0),
      attributions: [],
      lines: [],
      totalCommissionAmount: "0",
      capsApplied,
      complianceBlocks,
      evaluationTrace: trace,
    };
  }

  const daAuth = state.authorizations.find(
    (a) => a.scopeType === "OPERATING_MODE" && a.scopeKey === "DIRECT_AFFILIATE"
  );
  if (!daAuth || daAuth.authorizationStatus !== "APPROVED") {
    complianceBlocks.push({
      exceptionCode: "EXPIRED_AUTHORIZATION",
      severity: "CRITICAL",
      influencerId: seller.id,
      summary: "DIRECT_AFFILIATE regulatory authorization inactive or expired",
    });
    trace.push("Step 6 (Regulatory Gate): FAIL CLOSED — DIRECT_AFFILIATE not approved");
    return {
      grossItemsAmount: grossTotal.toFixed(0),
      eligibleNetAmount: allEligibleBase.toFixed(0),
      attributions: [],
      lines: [],
      totalCommissionAmount: "0",
      capsApplied,
      complianceBlocks,
      evaluationTrace: trace,
    };
  }

  // Check MLM gate if requested
  const parentEdge = state.referralEdges.find(
    (e) => e.childInfluencerId === seller.id && e.status === "ACTIVE"
  );
  const mlmAuth = state.authorizations.find(
    (a) => a.scopeType === "OPERATING_MODE" && a.scopeKey === "REGULATED_MLM"
  );
  const mlmKill = state.killSwitches.some(
    (k) => k.isBlocked && k.targetKey === "REGULATED_MLM"
  );
  if (raw.request_upline_evaluation && (!mlmAuth || mlmAuth.authorizationStatus !== "APPROVED" || mlmKill)) {
    complianceBlocks.push({
      exceptionCode: "UNAUTHORIZED_MLM",
      severity: "CRITICAL",
      influencerId: parentEdge?.parentInfluencerId ?? seller.id,
      summary: "Blocked upline MLM payout: REGULATED_MLM gate closed (Pending Decree 137/2026/ND-CP authorization)",
    });
    trace.push("Step 8b (MLM Gate — FAIL CLOSED): Upline commission blocked under Decree 137/2026/ND-CP");
  }

  let directPool = pctOf(gatedBase, plan.ratePct, "VND");
  trace.push(`Step 8 (Base Pool): ${directPool.toFixed(0)} VND (${plan.ratePct}% of ${gatedBase.toFixed(0)} VND)`);

  // Campaigns
  const priorBase = state.commissions
    .filter((c) => c.beneficiaryInfluencerId === seller.id && c.direction === "CREDIT")
    .reduce<Decimal>((acc, c) => acc.plus(dec(c.eligibleBaseAmount ?? 0)), ZERO);
  const cumSales = priorBase.plus(gatedBase);

  const matchingCampaigns = state.campaigns.filter((c) => {
    if (c.approvalState !== "ACTIVE") return false;
    if (cumSales.lt(dec(c.minNetSalesThresholdVnd ?? 0))) return false;
    return items.some((it: any) => matchesSkuCsv(c.productSkusCsv, it.sku));
  });

  const exclusives = matchingCampaigns.filter((c) => c.isExclusive);
  let winningCampaigns: Array<Record<string, any>> = [];
  if (exclusives.length > 0) {
    exclusives.sort((a, b) => b.priority - a.priority);
    winningCampaigns = [exclusives[0]];
  } else {
    const groups = new Map<string, Record<string, any>>();
    for (const c of matchingCampaigns) {
      const cur = groups.get(c.stackingGroup);
      if (!cur || c.priority > cur.priority) groups.set(c.stackingGroup, c);
    }
    winningCampaigns = Array.from(groups.values());
  }

  const lines: Array<Record<string, any>> = [];
  const attributions: Array<Record<string, any>> = [];

  if (collab) {
    const partner = state.influencers.find((i) => i.id === collab.partnerInfluencerId);
    if (partner) {
      const sShare = dec(collab.sellerSharePct).div(HUNDRED);
      const pShare = dec(collab.partnerSharePct).div(HUNDRED);
      const sAmt = roundMoney(directPool.mul(sShare), "VND");
      const pAmt = minDec(directPool.minus(sAmt), roundMoney(directPool.mul(pShare), "VND"));
      attributions.push(
        { influencerId: seller.id, referralCode: seller.referralCode, role: "CROSS_REFERRAL_SELLER", allocationShare: sShare.toFixed(4) },
        { influencerId: partner.id, referralCode: partner.referralCode, role: "CROSS_REFERRAL_PARTNER", allocationShare: pShare.toFixed(4) }
      );
      lines.push(
        {
          beneficiaryInfluencerId: seller.id,
          beneficiaryReferralCode: seller.referralCode,
          entryType: "CROSS_REFERRAL_ACCRUAL",
          ruleCode: "RETAIL-10PCT",
          ruleVersion: 1,
          eligibleBaseAmount: gatedBase.toFixed(0),
          amount: sAmt.toFixed(0),
          notes: `Cross-referral seller (${collab.sellerSharePct}% of ${directPool.toFixed(0)} VND pool)`,
        },
        {
          beneficiaryInfluencerId: partner.id,
          beneficiaryReferralCode: partner.referralCode,
          entryType: "CROSS_REFERRAL_ACCRUAL",
          ruleCode: "RETAIL-10PCT",
          ruleVersion: 1,
          eligibleBaseAmount: gatedBase.toFixed(0),
          amount: pAmt.toFixed(0),
          notes: `Cross-referral partner (${collab.partnerSharePct}% of ${directPool.toFixed(0)} VND pool)`,
        }
      );
      trace.push(`Step 7 (Cross-Referral): Split single pool ${sAmt.toFixed(0)} + ${pAmt.toFixed(0)} VND`);
    }
  } else {
    attributions.push({
      influencerId: seller.id,
      referralCode: seller.referralCode,
      role: "DIRECT_SELLER",
      allocationShare: "1.0000",
    });
    lines.push({
      beneficiaryInfluencerId: seller.id,
      beneficiaryReferralCode: seller.referralCode,
      entryType: "BASE_ACCRUAL",
      ruleCode: "RETAIL-10PCT",
      ruleVersion: 1,
      eligibleBaseAmount: gatedBase.toFixed(0),
      amount: directPool.toFixed(0),
      notes: "Direct retail sale commission (VN-RETAIL-BASE v1)",
    });
  }

  const hardCap = pctOf(gatedBase, plan.hardAggregateCapPct, "VND");
  let running = directPool;

  for (const wc of winningCampaigns) {
    let bonus =
      wc.bonusType === "PERCENTAGE"
        ? pctOf(gatedBase, wc.bonusValue, "VND")
        : roundMoney(wc.bonusValue, "VND");
    const remBudget = maxDec(ZERO, dec(wc.budgetTotalVnd).minus(dec(wc.budgetReservedVnd)));
    bonus = minDec(bonus, remBudget);
    const remCap = maxDec(ZERO, hardCap.minus(running));
    if (bonus.gt(remCap)) {
      bonus = remCap;
      capsApplied.push(`Hard aggregate cap (${plan.hardAggregateCapPct}%) applied`);
    }
    if (bonus.gt(ZERO)) {
      running = running.plus(bonus);
      lines.push({
        beneficiaryInfluencerId: seller.id,
        beneficiaryReferralCode: seller.referralCode,
        entryType: "CAMPAIGN_BONUS",
        ruleCode: wc.campaignCode,
        ruleVersion: wc.version,
        campaignId: wc.id,
        eligibleBaseAmount: gatedBase.toFixed(0),
        amount: bonus.toFixed(0),
        notes: `Campaign bonus (${wc.campaignCode})`,
      });
      trace.push(`Step 9-10 (Campaign): +${bonus.toFixed(0)} VND via ${wc.campaignCode}`);
    }
  }

  const total = lines.reduce<Decimal>((acc, l) => acc.plus(dec(l.amount)), ZERO);
  return {
    grossItemsAmount: grossTotal.toFixed(0),
    eligibleNetAmount: allEligibleBase.toFixed(0),
    attributions,
    lines,
    totalCommissionAmount: total.toFixed(0),
    capsApplied,
    complianceBlocks,
    evaluationTrace: trace,
  };
}

async function ingestDemoOrder(state: DemoState, raw: Record<string, any>) {
  if (raw.event_type === "order.refunded") {
    const ord = state.orders.find((o) => o.externalOrderId === raw.external_order_id);
    if (!ord) throw new Error(`Order ${raw.external_order_id} not found`);
    const origEligible = dec(ord.eligibleNetAmount).plus(dec(ord.refundedAmount));
    const delta = minDec(
      origEligible.minus(dec(ord.refundedAmount)),
      dec(raw.refund_amount ?? origEligible)
    );
    const newRef = dec(ord.refundedAmount).plus(delta);
    const ratio = origEligible.gt(ZERO) ? newRef.div(origEligible) : dec(1);

    const credits = state.commissions.filter(
      (c) => c.orderId === ord.id && c.direction === "CREDIT"
    );
    let revSum = ZERO;
    for (const cr of credits) {
      const alreadyRev = state.commissions
        .filter((d) => d.reversalOfId === cr.id)
        .reduce<Decimal>((a, d) => a.plus(dec(d.amount)), ZERO);
      const targetRev = roundMoney(dec(cr.amount).mul(ratio), "VND");
      const revDelta = maxDec(ZERO, targetRev.minus(alreadyRev));
      if (revDelta.lte(ZERO)) continue;

      state.commissions.push({
        id: uid("comm"),
        orderId: ord.id,
        orderExternalId: ord.externalOrderId,
        beneficiaryInfluencerId: cr.beneficiaryInfluencerId,
        entryType: "REFUND_REVERSAL",
        direction: "DEBIT",
        ruleCode: cr.ruleCode,
        ruleVersion: cr.ruleVersion,
        campaignId: cr.campaignId ?? null,
        eligibleBaseAmount: delta.toFixed(0),
        amount: revDelta.toFixed(0),
        signedAmount: revDelta.negated().toFixed(0),
        ledgerStatus: "REVERSAL_COMPENSATING",
        reversalOfId: cr.id,
        createdAt: new Date().toISOString(),
        notes: `Compensating refund reversal against ${cr.ruleCode}`,
      });

      const w = getWallet(state, cr.beneficiaryInfluencerId);
      if (cr.ledgerStatus === "HELD") {
        w.held = dec(w.held).minus(revDelta).toFixed(0);
      } else {
        w.available = dec(w.available).minus(revDelta).toFixed(0);
      }
      revSum = revSum.plus(revDelta);
    }

    ord.refundedAmount = newRef.toFixed(0);
    ord.eligibleNetAmount = maxDec(ZERO, origEligible.minus(newRef)).toFixed(0);
    ord.status = newRef.gte(origEligible) ? "REFUNDED" : "PARTIALLY_REFUNDED";
    await appendDemoAudit(state, "SYSTEM", "ORDER_REFUND_PROCESSED", "Order", ord.id, `Reversed ${revSum.toFixed(0)} VND`);
    return {
      idempotentReplay: false,
      orderId: ord.id,
      externalOrderId: ord.externalOrderId,
      commissionsAccrued: revSum.negated().toFixed(0),
    };
  }

  const existing = state.orders.find(
    (o) =>
      o.idempotencyKey === raw.idempotency_key ||
      o.externalOrderId === raw.external_order_id
  );
  if (existing) {
    return {
      idempotentReplay: true,
      orderId: existing.id,
      externalOrderId: existing.externalOrderId,
      commissionsAccrued: existing.totalCommission,
    };
  }

  const custKey = raw.customer?.id ?? raw.customer?.email ?? `anon_${Date.now()}`;
  const isRepeat = state.orders.some((o) => o.customerKey === custKey);
  const evalRes = evaluateDemoOrder(state, raw);

  const ordId = uid("ord");
  state.orders.push({
    id: ordId,
    externalOrderId: raw.external_order_id,
    idempotencyKey: raw.idempotency_key,
    customerKey: custKey,
    isRepeatCustomer: isRepeat,
    status: "PAID",
    grossItemsAmount: evalRes.grossItemsAmount,
    refundedAmount: "0",
    eligibleNetAmount: evalRes.eligibleNetAmount,
    items: raw.items ?? [],
    attributions: evalRes.attributions,
    totalCommission: evalRes.totalCommissionAmount,
    paidAt: new Date().toISOString(),
  });

  for (const b of evalRes.complianceBlocks) {
    const inf = b.influencerId
      ? state.influencers.find((i) => i.id === b.influencerId)
      : null;
    state.exceptions.unshift({
      id: uid("ex"),
      exceptionCode: b.exceptionCode,
      severity: b.severity,
      status: "OPEN",
      influencer: inf
        ? { referralCode: inf.referralCode, publicAlias: inf.publicAlias, category: inf.category }
        : null,
      summary: b.summary,
      createdAt: new Date().toISOString(),
    });
    await appendDemoAudit(state, "SYSTEM", `COMPLIANCE_BLOCKED_${b.exceptionCode}`, "Order", ordId, b.summary);
  }

  for (const l of evalRes.lines) {
    state.commissions.unshift({
      id: uid("comm"),
      orderId: ordId,
      orderExternalId: raw.external_order_id,
      beneficiaryInfluencerId: l.beneficiaryInfluencerId,
      entryType: l.entryType,
      direction: "CREDIT",
      ruleCode: l.ruleCode,
      ruleVersion: l.ruleVersion,
      campaignId: l.campaignId ?? null,
      eligibleBaseAmount: l.eligibleBaseAmount,
      amount: l.amount,
      signedAmount: l.amount,
      ledgerStatus: "HELD",
      holdUntil: new Date(Date.now() + 14 * 86400_000).toISOString(),
      createdAt: new Date().toISOString(),
      notes: l.notes,
    });

    if (l.campaignId) {
      const c = state.campaigns.find((x) => x.id === l.campaignId);
      if (c) c.budgetReservedVnd = dec(c.budgetReservedVnd).plus(dec(l.amount)).toFixed(0);
    }

    const w = getWallet(state, l.beneficiaryInfluencerId);
    w.held = dec(w.held).plus(dec(l.amount)).toFixed(0);
  }

  await appendDemoAudit(state, "SYSTEM", "ORDER_PAID_PROCESSED", "Order", ordId, `Accrued ${evalRes.totalCommissionAmount} VND`);

  return {
    idempotentReplay: false,
    orderId: ordId,
    externalOrderId: raw.external_order_id,
    commissionsAccrued: evalRes.totalCommissionAmount,
  };
}

async function settleDemoPayoutBatch(state: DemoState, actorId: string, nowIso: string) {
  // Release HELD to available first
  for (const inf of state.influencers) {
    const w = getWallet(state, inf.id);
    const heldAmt = dec(w.held);
    if (heldAmt.gt(ZERO)) {
      w.held = "0";
      w.available = dec(w.available).plus(heldAmt).toFixed(0);
    }
  }
  for (const c of state.commissions) {
    if (c.direction === "CREDIT" && c.ledgerStatus === "HELD") {
      c.ledgerStatus = "APPROVED_PAYABLE";
    }
  }

  const items: Array<Record<string, any>> = [];
  let totalGross = ZERO;
  let totalTax = ZERO;
  let totalNet = ZERO;

  for (const inf of state.influencers) {
    const w = getWallet(state, inf.id);
    const avail = dec(w.available);
    if (avail.lte(ZERO)) continue; // Zero negative payout!
    const pit = avail.gte(2000000) ? pctOf(avail, 10, "VND") : ZERO;
    const net = avail.minus(pit);
    totalGross = totalGross.plus(avail);
    totalTax = totalTax.plus(pit);
    totalNet = totalNet.plus(net);
    w.available = "0";

    for (const c of state.commissions) {
      if (c.beneficiaryInfluencerId === inf.id && c.ledgerStatus === "APPROVED_PAYABLE") {
        c.ledgerStatus = "PAID_OUT";
      }
    }

    items.push({
      id: uid("pi"),
      influencerId: inf.id,
      influencer: {
        referralCode: inf.referralCode,
        publicAlias: inf.publicAlias,
        bankName: inf.bankName ?? "Vietcombank",
        taxCode: inf.taxCode ?? "",
      },
      bankAccountSnapshot: inf.bankAccountMasked ?? "VCB-****",
      grossAmount: avail.toFixed(0),
      pitWithheldAmount: pit.toFixed(0),
      netPayoutAmount: net.toFixed(0),
      bankReference: `NAPAS-${inf.referralCode}-${Date.now().toString(36).toUpperCase()}`,
      reconciliationStatus: "SETTLED",
    });
  }

  const stamp = Date.now().toString(36).toUpperCase();
  const batch = {
    id: uid("batch"),
    batchCode: `PAY-VND-${stamp}`,
    reconciliationId: `RECON-VND-${stamp}`,
    currency: "VND",
    totalGrossAmount: totalGross.toFixed(0),
    totalTaxWithheld: totalTax.toFixed(0),
    totalNetAmount: totalNet.toFixed(0),
    payeeCount: items.length,
    status: "SETTLED",
    approvedById: actorId,
    createdAt: nowIso,
    items,
  };
  state.payoutBatches.unshift(batch);
  await appendDemoAudit(state, "FINANCE_APPROVER", "PAYOUT_BATCH_SETTLED", "PayoutBatch", batch.id, `Settled ${batch.batchCode}`);
  return batch;
}

function computeDemoReconciliation(state: DemoState) {
  const netJournal = state.commissions.reduce<Decimal>((a, c) => a.plus(dec(c.signedAmount)), ZERO);
  const settledGross = state.payoutBatches.reduce<Decimal>(
    (a, b) => a.plus(dec(b.totalGrossAmount)),
    ZERO
  );
  let held = ZERO;
  let availPayable = ZERO;
  let clawback = ZERO;
  let netWallet = ZERO;
  for (const inf of state.influencers) {
    const w = getWallet(state, inf.id);
    const h = dec(w.held);
    const av = dec(w.available);
    held = held.plus(h);
    if (av.gte(ZERO)) availPayable = availPayable.plus(av);
    else clawback = clawback.plus(av.abs());
    netWallet = netWallet.plus(h).plus(av);
  }
  const rhs = settledGross.plus(netWallet);
  const variance = netJournal.minus(rhs);
  return {
    currency: "VND",
    netJournalEarned: netJournal.toFixed(0),
    settledGrossPayouts: settledGross.toFixed(0),
    heldLiability: held.toFixed(0),
    availablePayableLiability: availPayable.toFixed(0),
    clawbackReceivable: clawback.toFixed(0),
    reconciledSum: rhs.toFixed(0),
    variance: variance.toFixed(0),
    isBalanced: variance.eq(ZERO),
  };
}

let cachedStatePromise: Promise<DemoState> | null = null;

async function loadDemoState(): Promise<DemoState> {
  if (!cachedStatePromise) {
    cachedStatePromise = (async () => {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) return JSON.parse(raw) as DemoState;
      } catch {
        // ignore storage errors
      }
      const fresh = await createInitialSeedState();
      saveDemoState(fresh);
      return fresh;
    })();
  }
  return cachedStatePromise;
}

function saveDemoState(state: DemoState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore quota errors
  }
}

export async function resetBrowserDemoData(): Promise<void> {
  localStorage.removeItem(STORAGE_KEY);
  cachedStatePromise = null;
  await loadDemoState();
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function errRes(status: number, code: string, detail: string): Response {
  return new Response(
    JSON.stringify({ status, code, title: code, detail }),
    { status, headers: { "Content-Type": "application/problem+json" } }
  );
}

let fetchInstalled = false;

export function installBrowserDemoRuntimeIfStatic(): boolean {
  if (typeof window === "undefined") return false;
  const isStatic =
    process.env.NEXT_PUBLIC_STATIC_DEMO === "1" ||
    window.location.hostname.endsWith("github.io");
  if (!isStatic) return false;
  if (fetchInstalled) return true;

  const nativeFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const u = new URL(rawUrl, window.location.origin);
    const v1Idx = u.pathname.indexOf("/v1/");
    if (v1Idx === -1) {
      return nativeFetch(input, init);
    }

    const subPath = u.pathname.slice(v1Idx); // starts with /v1/...
    const method = (init?.method ?? "GET").toUpperCase();
    const bodyText = typeof init?.body === "string" ? init.body : "";
    const bodyJson = bodyText ? JSON.parse(bodyText) : {};

    const state = await loadDemoState();
    const activeUser =
      state.users.find((x) => x.id === state.activeUserId) ?? state.users[0];
    const activeInf =
      state.influencers.find((i) => i.userId === activeUser.id) ?? null;

    // 1. /v1/auth/session
    if (subPath === "/v1/auth/session") {
      if (method === "GET") {
        const personas = state.users.map((usr) => ({
          ...usr,
          influencer: state.influencers.find((i) => i.userId === usr.id) ?? null,
        }));
        return jsonRes({
          actor: {
            userId: activeUser.id,
            email: activeUser.email,
            role: activeUser.role,
            influencerId: activeInf?.id ?? null,
          },
          personas,
        });
      }
      if (method === "POST") {
        const target = state.users.find((x) => x.id === bodyJson.user_id) ?? state.users[0];
        state.activeUserId = target.id;
        saveDemoState(state);
        const inf = state.influencers.find((i) => i.userId === target.id) ?? null;
        return jsonRes({
          access_token: `demo_tok_${target.id}`,
          token_type: "Bearer",
          user: {
            id: target.id,
            email: target.email,
            fullName: target.fullName,
            role: target.role,
            influencerId: inf?.id ?? null,
            referralCode: inf?.referralCode ?? null,
            mfaVerified: true,
          },
        });
      }
    }

    // 2. OTP endpoints
    if (subPath === "/v1/auth/otp/request" && method === "POST") {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      const ch = {
        id: uid("otp"),
        target: String(bodyJson.target ?? "").toLowerCase(),
        code,
        verified: false,
      };
      state.otpChallenges.push(ch);
      saveDemoState(state);
      return jsonRes({
        challenge_id: ch.id,
        target: ch.target,
        channel: bodyJson.channel ?? "SMS",
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        dev_otp_code: code,
      }, 201);
    }

    if (subPath === "/v1/auth/otp/verify" && method === "POST") {
      const ch = state.otpChallenges.find((c) => c.id === bodyJson.challenge_id);
      if (!ch || ch.code !== String(bodyJson.code)) {
        return errRes(422, "OTP_INVALID", "Invalid 6-digit OTP verification code");
      }
      ch.verified = true;
      saveDemoState(state);
      return jsonRes({ verified: true, challenge_id: ch.id });
    }

    // 3. Influencers
    if (subPath === "/v1/influencers" && method === "GET") {
      const items = state.influencers.map((inf) => {
        const usr = state.users.find((x) => x.id === inf.userId)!;
        const shouldMask = ["SUPPORT", "REGIONAL_MANAGER", "AUDITOR"].includes(activeUser.role);
        return {
          id: inf.id,
          referral_code: inf.referralCode,
          full_name: usr.fullName,
          public_alias: inf.publicAlias,
          email: shouldMask ? maskEmail(usr.email) : usr.email,
          phone: shouldMask ? maskPhone(usr.phone) : usr.phone,
          tax_code: shouldMask && inf.taxCode ? `***${inf.taxCode.slice(-3)}` : inf.taxCode,
          eligibility_status: inf.eligibilityStatus,
          category: inf.category,
          region: inf.region,
        };
      });
      return jsonRes({ items, next_cursor: null });
    }

    if (subPath === "/v1/influencers" && method === "POST") {
      const ch = state.otpChallenges.find((c) => c.id === bodyJson.otp_challenge_id && c.verified);
      if (!ch) return errRes(422, "OTP_UNVERIFIED", "Complete OTP verification first");
      const email = String(bodyJson.email).toLowerCase();
      if (state.users.some((x) => x.email.toLowerCase() === email)) {
        return errRes(409, "ACCOUNT_ALREADY_EXISTS", "Email already registered");
      }
      const code = `VN${String(bodyJson.full_name).replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 4)}${Math.floor(100 + Math.random() * 899)}`;
      const newUserId = uid("usr");
      const newInfId = uid("inf");
      state.users.push({
        id: newUserId,
        email,
        phone: bodyJson.phone,
        fullName: bodyJson.full_name,
        role: "INFLUENCER",
        mfaVerified: false,
        locale: bodyJson.locale ?? "vi",
      });
      const elig = bodyJson.category === "PHYSICIAN" ? "RESTRICTED" : "ELIGIBLE";
      state.influencers.unshift({
        id: newInfId,
        userId: newUserId,
        referralCode: code,
        publicAlias: bodyJson.full_name,
        rankingOptIn: true,
        category: bodyJson.category,
        eligibilityStatus: elig,
        region: bodyJson.region ?? "SOUTH",
        contractVersion: "VN-PARTICIPANT-2026.1",
        linkClicks: 12,
        trainingCompleted: true,
        credentials: [],
        createdAt: new Date().toISOString(),
      });
      await appendDemoAudit(state, "INFLUENCER", "INFLUENCER_REGISTERED", "Influencer", newInfId, `Onboarded ${code}`);
      saveDemoState(state);
      const shareUrl = `https://shop.vn-sportsnutrition.vn/?ref=${code}`;
      const qrDataUrl = await QRCode.toDataURL(shareUrl, { margin: 1, width: 220 });
      return jsonRes({
        id: newInfId,
        referral_code: code,
        eligibility_status: elig,
        share_url: shareUrl,
        qr_code_data_url: qrDataUrl,
      }, 201);
    }

    if (subPath.startsWith("/v1/influencers/") && method === "PATCH") {
      const id = subPath.split("/").pop()!;
      const inf = state.influencers.find((i) => i.id === id);
      if (!inf) return errRes(404, "NOT_FOUND", "Influencer not found");
      if (bodyJson.ranking_opt_in !== undefined) inf.rankingOptIn = bodyJson.ranking_opt_in;
      saveDemoState(state);
      return jsonRes(inf);
    }

    // 4. Scoped Influencer Dashboard (/v1/me/dashboard)
    if (subPath === "/v1/me/dashboard" && method === "GET") {
      const targetId = u.searchParams.get("influencer_id") ?? activeInf?.id;
      if (!targetId) return errRes(400, "INFLUENCER_SCOPE_REQUIRED", "Switch to an INFLUENCER role");
      if (activeUser.role === "INFLUENCER" && activeInf?.id !== targetId) {
        return errRes(403, "RESOURCE_FORBIDDEN", "Influencer A cannot access Influencer B records");
      }
      const inf = state.influencers.find((i) => i.id === targetId)!;
      const usr = state.users.find((x) => x.id === inf.userId)!;
      const skuFilter = u.searchParams.get("sku") || "";

      let netSales = ZERO;
      let ordersCount = 0;
      const custSet = new Set<string>();
      let repeats = 0;

      for (const ord of state.orders) {
        if (ord.status === "REFUNDED") continue;
        const myAttr = (ord.attributions ?? []).find((a: any) => a.influencerId === inf.id);
        if (!myAttr) continue;
        if (skuFilter && !(ord.items ?? []).some((it: any) => it.sku === skuFilter)) continue;
        ordersCount += 1;
        custSet.add(ord.customerKey);
        if (ord.isRepeatCustomer) repeats += 1;
        netSales = netSales.plus(dec(ord.eligibleNetAmount).mul(dec(myAttr.allocationShare)));
      }

      const myComm = state.commissions.filter((c) => c.beneficiaryInfluencerId === inf.id);
      const w = getWallet(state, inf.id);
      const paidNet = state.payoutBatches
        .flatMap((b) => b.items)
        .filter((pi: any) => pi.influencerId === inf.id)
        .reduce<Decimal>((a, pi: any) => a.plus(dec(pi.netPayoutAmount)), ZERO);

      const shareUrl = `https://shop.vn-sportsnutrition.vn/?ref=${inf.referralCode}`;
      const qrDataUrl = await QRCode.toDataURL(shareUrl, { margin: 1, width: 200 });

      const ranked = state.influencers
        .filter((i) => i.eligibilityStatus === "ELIGIBLE")
        .map((i) => {
          const s = state.commissions
            .filter((c) => c.beneficiaryInfluencerId === i.id)
            .reduce<Decimal>((a, c) => a.plus(dec(c.signedAmount)), ZERO);
          return { inf: i, score: Number(s.toFixed(0)) };
        })
        .sort((a, b) => b.score - a.score);

      const myRankIdx = ranked.findIndex((r) => r.inf.id === inf.id);

      return jsonRes({
        influencer: {
          id: inf.id,
          referral_code: inf.referralCode,
          full_name: usr.fullName,
          public_alias: inf.publicAlias,
          category: inf.category,
          region: inf.region,
          eligibility_status: inf.eligibilityStatus,
          ranking_opt_in: inf.rankingOptIn,
          active_contract_version: inf.contractVersion,
          share_url: shareUrl,
          qr_code_data_url: qrDataUrl,
        },
        kpis: {
          currency: "VND",
          eligible_net_sales: roundMoney(netSales).toFixed(0),
          verified_orders: ordersCount,
          qualified_customers: custSet.size,
          new_customers: Math.max(0, custSet.size - repeats),
          repeat_customers: repeats,
          link_clicks: inf.linkClicks,
          click_conversion_pct: Number(((ordersCount / Math.max(1, inf.linkClicks)) * 100).toFixed(2)),
          commission_held: maxDec(ZERO, dec(w.held)).toFixed(0),
          commission_payable: maxDec(ZERO, dec(w.available)).toFixed(0),
          commission_paid_net: paidNet.toFixed(0),
          rank: myRankIdx >= 0 ? myRankIdx + 1 : 1,
          total_ranked_peers: ranked.length,
        },
        campaign_progress: state.campaigns
          .filter((c) => c.approvalState === "ACTIVE")
          .map((c) => {
            const th = dec(c.minNetSalesThresholdVnd);
            const pct = th.gt(ZERO) ? Math.min(100, Number(netSales.div(th).mul(100).toFixed(1))) : 100;
            return {
              id: c.id,
              campaign_code: c.campaignCode,
              name_vi: c.nameVi,
              name_en: c.nameEn,
              bonus_type: c.bonusType,
              bonus_value: c.bonusValue,
              threshold_vnd: th.toFixed(0),
              progress_pct: pct,
            };
          }),
        leaderboard: ranked.map((r, idx) => ({
          rank: idx + 1,
          display_name: r.inf.rankingOptIn ? r.inf.publicAlias : `Member #${r.inf.id.slice(-4)}`,
          region: r.inf.region,
          category: r.inf.category,
          is_me: r.inf.id === inf.id,
          tier_badge: idx === 0 ? "DIAMOND" : idx < 3 ? "GOLD" : "RISING",
        })),
        statement: myComm.map((c) => ({
          id: c.id,
          order_external_id: c.orderExternalId,
          entry_type: c.entryType,
          direction: c.direction,
          rule_code: c.ruleCode,
          rule_version: c.ruleVersion,
          signed_amount: c.signedAmount,
          ledger_status: c.ledgerStatus,
          created_at: c.createdAt,
        })),
      });
    }

    // 5. Products
    if (subPath === "/v1/products") {
      if (method === "GET") {
        const items = state.products.map((p) => ({
          ...p,
          claims:
            activeUser.role === "INFLUENCER"
              ? p.claims.filter((c: any) => c.approvalStatus === "APPROVED")
              : p.claims,
        }));
        return jsonRes({ items });
      }
      if (method === "POST") {
        if (!["LEGAL_APPROVER", "SYSTEM_ADMIN"].includes(activeUser.role)) {
          return errRes(403, "FORBIDDEN_ROLE", "Switch to LEGAL_APPROVER to modify SKU regulatory status");
        }
        const prod = state.products.find((p) => p.sku === bodyJson.sku);
        if (!prod) return errRes(404, "SKU_NOT_FOUND", "SKU not found");
        if (bodyJson.authorization_status) prod.authorizationStatus = bodyJson.authorization_status;
        if (bodyJson.commercial_active !== undefined) prod.commercialActive = bodyJson.commercial_active;
        if (bodyJson.legal_classification) prod.legalClassification = bodyJson.legal_classification;
        if (bodyJson.declaration_doc_id) prod.declarationDocId = bodyJson.declaration_doc_id;
        await appendDemoAudit(state, activeUser.role, "PRODUCT_REGULATORY_UPDATED", "Product", prod.sku, bodyJson.reason);
        saveDemoState(state);
        return jsonRes(prod);
      }
    }

    // 6. Cross-Referrals
    if (subPath === "/v1/cross-referrals") {
      const enrich = (c: any) => ({
        ...c,
        sellerInfluencer: state.influencers.find((i) => i.id === c.sellerInfluencerId),
        partnerInfluencer: state.influencers.find((i) => i.id === c.partnerInfluencerId),
      });
      if (method === "GET") {
        const list = activeInf
          ? state.collabs.filter(
              (c) => c.sellerInfluencerId === activeInf.id || c.partnerInfluencerId === activeInf.id
            )
          : state.collabs;
        return jsonRes({ items: list.map(enrich) });
      }
      if (method === "POST") {
        if (bodyJson.collab_id) {
          const c = state.collabs.find((x) => x.id === bodyJson.collab_id);
          if (!c) return errRes(404, "NOT_FOUND", "Collaboration not found");
          c.status = "ACTIVE";
          saveDemoState(state);
          return jsonRes(enrich(c));
        }
        const partner = state.influencers.find(
          (i) => i.referralCode === String(bodyJson.partner_referral_code ?? "").toUpperCase()
        );
        if (!partner) return errRes(404, "PARTNER_NOT_FOUND", "Partner referral code not found");
        const sPct = Number(bodyJson.seller_share_pct ?? 70);
        const pPct = Number(bodyJson.partner_share_pct ?? 30);
        if (sPct + pPct > 100 || sPct <= 0 || pPct <= 0) {
          return errRes(422, "COLLAB_POOL_EXCEEDED", "Combined split cannot exceed 100% of single sale pool");
        }
        const created = {
          id: uid("xr"),
          collabCode: `XREF-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
          sellerInfluencerId: activeInf?.id ?? state.influencers[0].id,
          partnerInfluencerId: partner.id,
          sellerSharePct: sPct,
          partnerSharePct: pPct,
          status: "PENDING_PARTNER",
        };
        state.collabs.unshift(created);
        saveDemoState(state);
        return jsonRes(enrich(created), 201);
      }
    }

    // 7. Central Admin Dashboard
    if (subPath === "/v1/admin/dashboard" && method === "GET") {
      if (["INFLUENCER", "SUPPORT"].includes(activeUser.role)) {
        return errRes(403, "FORBIDDEN_ROLE", "Role not permitted for Central Analytics");
      }
      const regionScope = activeUser.role === "REGIONAL_MANAGER" ? activeUser.managedRegion : null;
      const scopedInf = regionScope
        ? state.influencers.filter((i) => i.region === regionScope)
        : state.influencers;
      const scopedInfIds = new Set(scopedInf.map((i) => i.id));

      let gross = ZERO;
      let netSales = ZERO;
      let cogs = ZERO;
      let activeOrders = 0;
      let repeatOrders = 0;
      const sellingIds = new Set<string>();

      for (const o of state.orders) {
        const attrs = (o.attributions ?? []).filter((a: any) => scopedInfIds.has(a.influencerId));
        if (regionScope && attrs.length === 0) continue;
        gross = gross.plus(dec(o.grossItemsAmount));
        netSales = netSales.plus(dec(o.eligibleNetAmount));
        if (o.status !== "REFUNDED") {
          activeOrders += 1;
          if (o.isRepeatCustomer) repeatOrders += 1;
          for (const it of o.items ?? []) {
            const p = state.products.find((x) => x.sku === it.sku);
            if (p) cogs = cogs.plus(dec(p.cogsVnd).mul(Number(it.quantity ?? 1)));
          }
        }
        attrs.forEach((a: any) => sellingIds.add(a.influencerId));
      }

      const netInc = state.commissions
        .filter((c) => scopedInfIds.has(c.beneficiaryInfluencerId))
        .reduce<Decimal>((a, c) => a.plus(dec(c.signedAmount)), ZERO);
      const margin = netSales.minus(cogs).minus(netInc);

      const byRegion = ["SOUTH", "NORTH", "CENTRAL"]
        .filter((r) => !regionScope || r === regionScope)
        .map((r) => {
          const rIds = new Set(scopedInf.filter((i) => i.region === r).map((i) => i.id));
          let s = ZERO;
          let ordCnt = 0;
          for (const o of state.orders) {
            if (o.status === "REFUNDED") continue;
            for (const a of o.attributions ?? []) {
              if (rIds.has(a.influencerId)) {
                s = s.plus(dec(o.eligibleNetAmount).mul(dec(a.allocationShare)));
                ordCnt += 1;
              }
            }
          }
          return { region: r, eligible_net_sales_vnd: roundMoney(s).toFixed(0), orders: ordCnt };
        });

      const byCategory = ["ATHLETE", "COACH", "FITNESS_CREATOR", "PHYSICIAN"].map((cat) => {
        const cInfs = scopedInf.filter((i) => i.category === cat);
        const cIds = new Set(cInfs.map((i) => i.id));
        let s = ZERO;
        for (const o of state.orders) {
          if (o.status === "REFUNDED") continue;
          for (const a of o.attributions ?? []) {
            if (cIds.has(a.influencerId)) {
              s = s.plus(dec(o.eligibleNetAmount).mul(dec(a.allocationShare)));
            }
          }
        }
        return {
          category: cat,
          influencers: cInfs.length,
          eligible_net_sales_vnd: roundMoney(s).toFixed(0),
        };
      });

      const topPerformers = scopedInf
        .map((inf) => {
          let s = ZERO;
          for (const o of state.orders) {
            if (o.status === "REFUNDED") continue;
            for (const a of o.attributions ?? []) {
              if (a.influencerId === inf.id) {
                s = s.plus(dec(o.eligibleNetAmount).mul(dec(a.allocationShare)));
              }
            }
          }
          return {
            referral_code: inf.referralCode,
            display_name: inf.publicAlias,
            region: inf.region,
            category: inf.category,
            verified_net_sales_vnd: roundMoney(s).toFixed(0),
            num: Number(s.toFixed(0)),
          };
        })
        .sort((a, b) => b.num - a.num)
        .map((p, idx) => ({ ...p, rank: idx + 1 }));

      return jsonRes({
        region_scope: regionScope ?? "ALL_VN",
        kpis: {
          registered_influencers: scopedInf.length,
          active_selling_influencers: sellingIds.size,
          eligible_net_sales_vnd: roundMoney(netSales).toFixed(0),
          net_incentives_vnd: roundMoney(netInc).toFixed(0),
          commission_to_sales_pct: netSales.gt(ZERO) ? Number(netInc.div(netSales).mul(100).toFixed(2)) : 0,
          margin_after_incentives_vnd: roundMoney(margin).toFixed(0),
          margin_after_incentives_pct: netSales.gt(ZERO) ? Number(margin.div(netSales).mul(100).toFixed(2)) : 0,
          verified_orders: activeOrders,
          repeat_customer_rate_pct: activeOrders > 0 ? Number(((repeatOrders / activeOrders) * 100).toFixed(1)) : 0,
          open_compliance_exceptions: state.exceptions.filter((e) => e.status === "OPEN").length,
        },
        by_region: byRegion,
        by_category: byCategory,
        campaigns: state.campaigns.map((c) => ({
          id: c.id,
          campaign_code: c.campaignCode,
          name_vi: c.nameVi,
          name_en: c.nameEn,
          approval_state: c.approvalState,
          is_exclusive: c.isExclusive,
          budget_total_vnd: c.budgetTotalVnd,
          budget_reserved_vnd: c.budgetReservedVnd,
        })),
        top_performers: topPerformers,
        finance_reconciliation:
          activeUser.role === "REGIONAL_MANAGER" ? null : computeDemoReconciliation(state),
      });
    }

    // 8. Campaigns & Segregation-of-Duties Approval
    if (subPath === "/v1/campaigns" && method === "POST") {
      if (!["COMMERCIAL_ADMIN", "SYSTEM_ADMIN"].includes(activeUser.role)) {
        return errRes(403, "FORBIDDEN_ROLE", "Switch to COMMERCIAL_ADMIN to draft campaigns");
      }
      const created = {
        id: uid("camp"),
        campaignCode: String(bodyJson.campaign_code).toUpperCase(),
        version: 1,
        nameVi: bodyJson.name_vi,
        nameEn: bodyJson.name_en,
        productSkusCsv: bodyJson.product_skus_csv ?? "*",
        minNetSalesThresholdVnd: "0",
        bonusType: bodyJson.bonus_type ?? "PERCENTAGE",
        bonusValue: String(bodyJson.bonus_value),
        budgetTotalVnd: String(bodyJson.budget_total_vnd),
        budgetReservedVnd: "0",
        stackingGroup: String(bodyJson.stacking_group ?? "DEFAULT").toUpperCase(),
        isExclusive: Boolean(bodyJson.is_exclusive),
        priority: Number(bodyJson.priority ?? 10),
        approvalState: "DRAFT",
        createdById: activeUser.id,
        financeApproverId: null,
        legalApproverId: null,
      };
      state.campaigns.unshift(created);
      await appendDemoAudit(state, activeUser.role, "CAMPAIGN_DRAFT_CREATED", "Campaign", created.campaignCode);
      saveDemoState(state);
      return jsonRes(created, 201);
    }

    if (subPath.endsWith("/submit") && subPath.startsWith("/v1/campaigns/") && method === "POST") {
      const id = subPath.split("/")[3];
      const camp = state.campaigns.find((c) => c.id === id);
      if (!camp) return errRes(404, "NOT_FOUND", "Campaign not found");
      camp.approvalState = "SUBMITTED";
      await appendDemoAudit(state, activeUser.role, "CAMPAIGN_SUBMITTED", "Campaign", camp.campaignCode);
      saveDemoState(state);
      return jsonRes(camp);
    }

    if (subPath.endsWith("/approve") && subPath.startsWith("/v1/campaigns/") && method === "POST") {
      const id = subPath.split("/")[3];
      const camp = state.campaigns.find((c) => c.id === id);
      if (!camp) return errRes(404, "NOT_FOUND", "Campaign not found");
      if (camp.createdById === activeUser.id) {
        return errRes(403, "SELF_APPROVAL_PROHIBITED", "Segregation of duties: Campaign author cannot self-approve");
      }
      if (camp.approvalState === "SUBMITTED") {
        if (activeUser.role !== "FINANCE_APPROVER") {
          return errRes(403, "FINANCE_APPROVAL_REQUIRED", "Switch to FINANCE_APPROVER for Stage 1 budget approval");
        }
        camp.approvalState = "FINANCE_APPROVED";
        camp.financeApproverId = activeUser.id;
        await appendDemoAudit(state, activeUser.role, "CAMPAIGN_FINANCE_APPROVED", "Campaign", camp.campaignCode);
        saveDemoState(state);
        return jsonRes(camp);
      }
      if (camp.approvalState === "FINANCE_APPROVED") {
        if (activeUser.role !== "LEGAL_APPROVER") {
          return errRes(403, "LEGAL_APPROVAL_REQUIRED", "Switch to LEGAL_APPROVER for Stage 2 regulatory activation");
        }
        camp.approvalState = "ACTIVE";
        camp.legalApproverId = activeUser.id;
        await appendDemoAudit(state, activeUser.role, "CAMPAIGN_ACTIVATED", "Campaign", camp.campaignCode);
        saveDemoState(state);
        return jsonRes(camp);
      }
      return errRes(409, "INVALID_STATE", `Campaign is already ${camp.approvalState}`);
    }

    // 9. Payout Batches & CSV Export
    if (subPath === "/v1/payout-batches") {
      if (method === "GET") {
        if (u.searchParams.get("format") === "csv") {
          const bId = u.searchParams.get("batch_id");
          const b = state.payoutBatches.find((x) => x.id === bId) ?? state.payoutBatches[0];
          const header = "batch_code,reconciliation_id,referral_code,payee_alias,currency,gross_amount,pit_withheld,net_payout,bank_ref";
          const rows = (b?.items ?? []).map((it: any) =>
            [
              b.batchCode,
              b.reconciliationId,
              it.influencer.referralCode,
              `"${it.influencer.publicAlias}"`,
              "VND",
              it.grossAmount,
              it.pitWithheldAmount,
              it.netPayoutAmount,
              it.bankReference,
            ].join(",")
          );
          return new Response([header, ...rows].join("\n"), {
            status: 200,
            headers: { "Content-Type": "text/csv;charset=utf-8" },
          });
        }
        return jsonRes({
          items: state.payoutBatches,
          reconciliation: computeDemoReconciliation(state),
        });
      }
      if (method === "POST") {
        if (activeUser.role !== "FINANCE_APPROVER") {
          return errRes(403, "FINANCE_ROLE_REQUIRED", "Switch to FINANCE_APPROVER to approve & settle payout batches");
        }
        const batch = await settleDemoPayoutBatch(state, activeUser.id, new Date().toISOString());
        saveDemoState(state);
        return jsonRes({ batch, reconciliation: computeDemoReconciliation(state) }, 201);
      }
    }

    // 10. Compliance Console & Audit Events
    if (subPath === "/v1/compliance/exceptions") {
      if (method === "GET") {
        if (["INFLUENCER", "REGIONAL_MANAGER"].includes(activeUser.role)) {
          return errRes(403, "FORBIDDEN_ROLE", "Role not permitted for Compliance Console");
        }
        const mlmAuth = state.authorizations.find((a) => a.scopeKey === "REGULATED_MLM");
        const mlmBlocked = state.killSwitches.some((k) => k.targetKey === "REGULATED_MLM" && k.isBlocked);
        return jsonRes({
          mlm_gate_status: {
            is_active: mlmAuth?.authorizationStatus === "APPROVED" && !mlmBlocked,
            authorization: mlmAuth,
          },
          authorizations: state.authorizations,
          kill_switches: state.killSwitches,
          products_and_claims: state.products,
          exceptions: state.exceptions,
          audit_chain_integrity: {
            valid: true,
            checkedCount: state.auditLogs.length,
            latestHash: state.auditLogs[state.auditLogs.length - 1]?.entryHash ?? "GENESIS",
          },
        });
      }
      if (method === "POST") {
        if (!["LEGAL_APPROVER", "SYSTEM_ADMIN"].includes(activeUser.role)) {
          return errRes(403, "FORBIDDEN_ROLE", "Switch to LEGAL_APPROVER or SYSTEM_ADMIN to modify compliance controls");
        }
        if (bodyJson.action === "TOGGLE_KILL_SWITCH") {
          const ks = state.killSwitches.find(
            (k) => k.targetType === bodyJson.target_type && k.targetKey === bodyJson.target_key
          );
          if (ks) {
            ks.isBlocked = bodyJson.is_blocked;
            ks.reason = bodyJson.reason;
          }
          await appendDemoAudit(
            state,
            activeUser.role,
            bodyJson.is_blocked ? "KILL_SWITCH_ENGAGED" : "KILL_SWITCH_RELEASED",
            "RuntimeKillSwitch",
            `${bodyJson.target_type}:${bodyJson.target_key}`,
            bodyJson.reason
          );
          saveDemoState(state);
          return jsonRes(ks ?? {});
        }
        if (bodyJson.action === "RESOLVE_EXCEPTION") {
          const ex = state.exceptions.find((e) => e.id === bodyJson.exception_id);
          if (ex) ex.status = "RESOLVED";
          await appendDemoAudit(state, activeUser.role, "COMPLIANCE_EXCEPTION_RESOLVED", "ComplianceException", bodyJson.exception_id);
          saveDemoState(state);
          return jsonRes(ex ?? {});
        }
      }
    }

    if (subPath === "/v1/audit-events" && method === "GET") {
      if (u.searchParams.get("format") === "csv") {
        const header = "sequence,timestamp_utc,actor_role,action,entity_type,entity_id,prev_hash,entry_hash";
        const rows = state.auditLogs.map((l) =>
          [l.sequence, l.createdAt, l.actorRole, l.action, l.entityType, l.entityId, l.prevEntryHash, l.entryHash].join(",")
        );
        return new Response([header, ...rows].join("\n"), {
          status: 200,
          headers: { "Content-Type": "text/csv;charset=utf-8" },
        });
      }
      return jsonRes({
        items: [...state.auditLogs].reverse().slice(0, 25),
        next_cursor: null,
      });
    }

    // 11. Simulator & Order Webhooks
    if (subPath === "/v1/commission-plans" && method === "GET") {
      return jsonRes({ items: state.plans });
    }

    if (subPath.endsWith("/simulate") && subPath.startsWith("/v1/commission-plans/") && method === "POST") {
      const sim = evaluateDemoOrder(state, bodyJson);
      return jsonRes({ simulation: true, ...sim });
    }

    if (subPath === "/v1/orders/dev-sign" && method === "POST") {
      const raw = JSON.stringify(bodyJson);
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = await sha256Browser(`${ts}.${raw}`);
      return jsonRes({ raw_body: raw, timestamp: ts, signature: `sha256=${sig}` });
    }

    if (subPath === "/v1/orders/webhook" && method === "POST") {
      const res = await ingestDemoOrder(state, bodyJson);
      saveDemoState(state);
      return jsonRes(res, res.idempotentReplay ? 200 : 201);
    }

    // 12. Privacy export
    if (subPath === "/v1/privacy" && method === "POST") {
      await appendDemoAudit(state, activeUser.role as Role, "DSR_ACCESS_EXPORT", "User", activeUser.id);
      saveDemoState(state);
      return jsonRes({ exported: true }, 201);
    }

    return errRes(404, "ENDPOINT_NOT_MOCKED", `Unhandled demo route ${method} ${subPath}`);
  };

  fetchInstalled = true;
  return true;
}

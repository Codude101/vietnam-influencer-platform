import { prisma, ensureDbPragmas } from "../src/lib/db";
import { sha256Hex } from "../src/lib/crypto";
import { dec } from "../src/lib/decimal";
import { appendAuditEvent } from "../src/lib/audit";
import { normalizeOrderWebhook } from "../src/lib/engine/webhook-adapters";
import {
  generatePayoutBatch,
  processOrderWebhookEvent,
} from "../src/lib/engine/commission-engine";

export async function seedPlatform() {
  await ensureDbPragmas();

  // Clean existing tables in FK-safe order for repeatable seeding
  await prisma.walletEntry.deleteMany();
  await prisma.payoutItem.deleteMany();
  await prisma.commissionEntry.deleteMany();
  await prisma.payoutBatch.deleteMany();
  await prisma.attribution.deleteMany();
  await prisma.orderItem.deleteMany();
  await prisma.order.deleteMany();
  await prisma.complianceException.deleteMany();
  await prisma.approvalRecord.deleteMany();
  await prisma.outboxEvent.deleteMany();
  await prisma.idempotencyRecord.deleteMany();
  await prisma.auditEvent.deleteMany();
  await prisma.notification.deleteMany();
  await prisma.dataSubjectRequest.deleteMany();
  await prisma.crossReferralCollaboration.deleteMany();
  await prisma.referralEdge.deleteMany();
  await prisma.participantContract.deleteMany();
  await prisma.professionalCredential.deleteMany();
  await prisma.approvedClaim.deleteMany();
  await prisma.product.deleteMany();
  await prisma.commissionRule.deleteMany();
  await prisma.commissionPlan.deleteMany();
  await prisma.campaign.deleteMany();
  await prisma.runtimeKillSwitch.deleteMany();
  await prisma.regulatoryAuthorization.deleteMany();
  await prisma.otpChallenge.deleteMany();
  await prisma.influencer.deleteMany();
  await prisma.user.deleteMany();

  const now = new Date();
  const past30d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const plus365d = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);

  // 1. Seed Staff & Governance Users across all SRS Section 3 Roles
  const [commercialAdmin, financeApprover, legalApprover, regionalMgr, supportUser, sysAdmin, auditor] =
    await Promise.all([
      prisma.user.create({
        data: {
          email: "commercial@vn-nutrition.vn",
          phone: "0901000001",
          fullName: "Đặng Hoàng Nam (Commercial Admin)",
          role: "COMMERCIAL_ADMIN",
          mfaEnabled: true,
          mfaVerified: true,
          otpVerifiedAt: past30d,
        },
      }),
      prisma.user.create({
        data: {
          email: "finance@vn-nutrition.vn",
          phone: "0901000002",
          fullName: "Vũ Thị Lan (Finance Approver)",
          role: "FINANCE_APPROVER",
          mfaEnabled: true,
          mfaVerified: true,
          otpVerifiedAt: past30d,
        },
      }),
      prisma.user.create({
        data: {
          email: "legal@vn-nutrition.vn",
          phone: "0901000003",
          fullName: "LS. Nguyễn Thu Hà (Legal & Regulatory)",
          role: "LEGAL_APPROVER",
          mfaEnabled: true,
          mfaVerified: true,
          otpVerifiedAt: past30d,
        },
      }),
      prisma.user.create({
        data: {
          email: "regional.south@vn-nutrition.vn",
          phone: "0901000004",
          fullName: "Trương Quốc Bảo (South Regional Mgr)",
          role: "REGIONAL_MANAGER",
          managedRegion: "SOUTH",
          otpVerifiedAt: past30d,
        },
      }),
      prisma.user.create({
        data: {
          email: "support@vn-nutrition.vn",
          phone: "0901000005",
          fullName: "Phan Thanh Tâm (Customer Support)",
          role: "SUPPORT",
          otpVerifiedAt: past30d,
        },
      }),
      prisma.user.create({
        data: {
          email: "sysadmin@vn-nutrition.vn",
          phone: "0901000006",
          fullName: "Hoàng Minh Tuấn (System Admin)",
          role: "SYSTEM_ADMIN",
          mfaEnabled: true,
          mfaVerified: true,
          otpVerifiedAt: past30d,
        },
      }),
      prisma.user.create({
        data: {
          email: "auditor@vn-nutrition.vn",
          phone: "0901000007",
          fullName: "Bùi Khánh Duy (Internal Auditor)",
          role: "AUDITOR",
          otpVerifiedAt: past30d,
        },
      }),
    ]);

  // 2. Statutory Regulatory Authorizations (Decree 137/2026/ND-CP & Decree 15/2018/ND-CP)
  // CRITICAL: REGULATED_MLM is PENDING / OFF until legal authorization is obtained!
  await prisma.regulatoryAuthorization.createMany({
    data: [
      {
        country: "VN",
        scopeType: "COUNTRY",
        scopeKey: "VN",
        decreeReference: "Vietnam E-Commerce & Food Safety Baseline",
        referenceNumber: "VN-MOIT-2026-001",
        authorizationStatus: "APPROVED",
        effectiveFrom: past30d,
        effectiveTo: plus365d,
        approvingOfficerId: legalApprover.id,
        approvingOfficerName: legalApprover.fullName,
        evidenceUri: "https://vault.vn-nutrition.internal/legal/moit-2026-001.pdf",
        evidenceChecksum: sha256Hex("VN-MOIT-2026-001"),
      },
      {
        country: "VN",
        scopeType: "OPERATING_MODE",
        scopeKey: "DIRECT_AFFILIATE",
        decreeReference: "Commercial Law & Non-MLM Retail Affiliate Opinion",
        referenceNumber: "VN-LEGAL-DA-2026-11",
        authorizationStatus: "APPROVED",
        effectiveFrom: past30d,
        effectiveTo: plus365d,
        approvingOfficerId: legalApprover.id,
        approvingOfficerName: legalApprover.fullName,
        evidenceUri: "https://vault.vn-nutrition.internal/legal/direct-affiliate-opinion.pdf",
        evidenceChecksum: sha256Hex("VN-LEGAL-DA-2026-11"),
      },
      {
        country: "VN",
        scopeType: "OPERATING_MODE",
        scopeKey: "CROSS_REFERRAL",
        decreeReference: "Single-Pool Collaboration Split Policy (Non-Recursive)",
        referenceNumber: "VN-LEGAL-XR-2026-12",
        authorizationStatus: "APPROVED",
        effectiveFrom: past30d,
        effectiveTo: plus365d,
        approvingOfficerId: legalApprover.id,
        approvingOfficerName: legalApprover.fullName,
        evidenceUri: "https://vault.vn-nutrition.internal/legal/cross-referral-policy.pdf",
        evidenceChecksum: sha256Hex("VN-LEGAL-XR-2026-12"),
      },
      {
        country: "VN",
        scopeType: "OPERATING_MODE",
        scopeKey: "REGULATED_MLM",
        decreeReference: "Decree 137/2026/ND-CP (Effective 1 July 2026)",
        referenceNumber: "UNISSUED-MLM-GATE-CLOSED",
        authorizationStatus: "PENDING",
        effectiveFrom: plus365d,
        approvingOfficerId: legalApprover.id,
        approvingOfficerName: legalApprover.fullName,
        evidenceUri: "https://vault.vn-nutrition.internal/legal/mlm-hold.pdf",
        evidenceChecksum: sha256Hex("UNISSUED-MLM-GATE-CLOSED"),
        notes: "Strictly OFF until Vietnam VCCA MLM registration certificate is granted.",
      },
    ],
  });

  // 3. Zero-Deploy Runtime Kill Switches
  await prisma.runtimeKillSwitch.createMany({
    data: [
      {
        targetType: "OPERATING_MODE",
        targetKey: "REGULATED_MLM",
        isBlocked: true,
        reason: "Default fail-closed lock per SRS Section 1 & 2 (Decree 137/2026/ND-CP)",
        updatedById: legalApprover.id,
      },
      {
        targetType: "FEATURE",
        targetKey: "PAYOUTS",
        isBlocked: false,
        reason: "Finance batch export operational",
        updatedById: sysAdmin.id,
      },
      {
        targetType: "GEOGRAPHY",
        targetKey: "VN",
        isBlocked: false,
        reason: "Vietnam primary market operational",
        updatedById: legalApprover.id,
      },
    ],
  });

  // 4. Initial 4 Sports Nutrition SKUs (HYDRA 0, ENERGY 40, ENDURA 80, SALT+) & Claims
  const hydra0 = await prisma.product.create({
    data: {
      sku: "HYDRA-0",
      nameVi: "HYDRA 0 Bột Điện Giải Không Đường (Hộp 20 gói)",
      nameEn: "HYDRA 0 Zero-Sugar Hydration Powder Sachet (20-pack)",
      format: "POWDER_SACHET",
      legalClassification: "SUPPLEMENTED_FOOD",
      declarationDocId: "ATTP-BCB-2026-HYDRA0",
      registrationNumber: "01/2026/DKSP-VN",
      evidenceUri: "https://vault.vn-nutrition.internal/sku/hydra0-declaration.pdf",
      evidenceChecksum: sha256Hex("ATTP-BCB-2026-HYDRA0"),
      authorizationStatus: "APPROVED",
      approvedFrom: past30d,
      approvedUntil: plus365d,
      approvingOfficerId: legalApprover.id,
      commercialActive: true,
      unitPriceVnd: dec(500000),
      cogsVnd: dec(165000),
      vatRatePct: dec(8),
      claims: {
        create: [
          {
            claimCode: "CLAIM-HYDRA-01",
            approvedText: "Bổ sung điện giải natri, kali và magie cho người tập luyện thể thao, 0g đường.",
            approvedTextEn: "Replenishes sodium, potassium, and magnesium electrolytes during exercise with 0g sugar.",
            materialType: "CLAIM",
            approvalStatus: "APPROVED",
            publicationStatus: "PUBLISHED",
            approvedById: legalApprover.id,
            expiresAt: plus365d,
            evidenceChecksum: sha256Hex("CLAIM-HYDRA-01"),
          },
          {
            claimCode: "CLAIM-UNAPPROVED-MEDICAL",
            approvedText: "Điều trị mất nước lâm sàng (CHƯA ĐƯỢC PHÊ DUYỆT - CẤM SỬ DỤNG)",
            approvedTextEn: "Treats clinical dehydration (UNAPPROVED MEDICAL CLAIM - BLOCKED)",
            materialType: "CLAIM",
            approvalStatus: "DRAFT",
            publicationStatus: "BLOCKED",
            evidenceChecksum: sha256Hex("CLAIM-UNAPPROVED-MEDICAL"),
          },
        ],
      },
    },
  });

  await prisma.product.create({
    data: {
      sku: "ENERGY-40",
      nameVi: "ENERGY 40 Bột Năng Lượng 40g Carb Kép (Hộp 15 gói)",
      nameEn: "ENERGY 40 Dual-Source 40g Carb Powder Sachet (15-pack)",
      format: "POWDER_SACHET",
      legalClassification: "SUPPLEMENTED_FOOD",
      declarationDocId: "ATTP-BCB-2026-ENERGY40",
      registrationNumber: "02/2026/DKSP-VN",
      evidenceUri: "https://vault.vn-nutrition.internal/sku/energy40-declaration.pdf",
      evidenceChecksum: sha256Hex("ATTP-BCB-2026-ENERGY40"),
      authorizationStatus: "APPROVED",
      approvedFrom: past30d,
      approvedUntil: plus365d,
      approvingOfficerId: legalApprover.id,
      commercialActive: true,
      unitPriceVnd: dec(500000),
      cogsVnd: dec(175000),
      vatRatePct: dec(8),
      claims: {
        create: [
          {
            claimCode: "CLAIM-ENERGY-01",
            approvedText: "Cung cấp 40g carbohydrate mỗi khẩu phần hỗ trợ duy trì năng lượng bền bỉ.",
            approvedTextEn: "Delivers 40g dual-source carbohydrates per serving to sustain endurance workouts.",
            materialType: "CAPTION",
            approvalStatus: "APPROVED",
            publicationStatus: "PUBLISHED",
            approvedById: legalApprover.id,
            expiresAt: plus365d,
            evidenceChecksum: sha256Hex("CLAIM-ENERGY-01"),
          },
        ],
      },
    },
  });

  await prisma.product.create({
    data: {
      sku: "ENDURA-80",
      nameVi: "ENDURA 80 Gel Năng Lượng Cao Cấp (Hộp 12 gói)",
      nameEn: "ENDURA 80 High-Carb Endurance Gel (12-pack)",
      format: "GEL",
      legalClassification: "HEALTH_PROTECTION_FOOD",
      declarationDocId: "ATTP-DKSP-2026-ENDURA80",
      registrationNumber: "03/2026/DKSP-VN",
      evidenceUri: "https://vault.vn-nutrition.internal/sku/endura80-registration.pdf",
      evidenceChecksum: sha256Hex("ATTP-DKSP-2026-ENDURA80"),
      authorizationStatus: "APPROVED",
      approvedFrom: past30d,
      approvedUntil: plus365d,
      approvingOfficerId: legalApprover.id,
      commercialActive: true,
      unitPriceVnd: dec(500000),
      cogsVnd: dec(180000),
      vatRatePct: dec(8),
      claims: {
        create: [
          {
            claimCode: "CLAIM-ENDURA-01",
            approvedText: "Hỗ trợ bổ sung năng lượng nhanh cho vận động viên chạy bộ đường dài và ba môn phối hợp.",
            approvedTextEn: "Fast-absorbing energy support formulated for marathoners and triathletes.",
            materialType: "CLAIM",
            approvalStatus: "APPROVED",
            publicationStatus: "PUBLISHED",
            approvedById: legalApprover.id,
            expiresAt: plus365d,
            evidenceChecksum: sha256Hex("CLAIM-ENDURA-01"),
          },
        ],
      },
    },
  });

  // SALT+ intentionally starts PENDING classification per SRS Section 1 ("Product classifications and launch permissions remain pending")
  await prisma.product.create({
    data: {
      sku: "SALT-PLUS",
      nameVi: "SALT+ Gel Muối Khoáng Cường Độ Cao (Đang chờ hồ sơ ATTP)",
      nameEn: "SALT+ High-Sodium Electrolyte Gel (Pending Regulatory Sign-Off)",
      format: "GEL",
      legalClassification: "UNVERIFIED",
      declarationDocId: null,
      authorizationStatus: "PENDING",
      commercialActive: false,
      unitPriceVnd: dec(450000),
      cogsVnd: dec(150000),
      vatRatePct: dec(8),
    },
  });

  // 5. Seed Influencer Personas (including Physician restricted persona)
  async function seedInfluencer(params: {
    email: string;
    phone: string;
    fullName: string;
    alias: string;
    code: string;
    category: string;
    region: string;
    province: string;
    eligibility: string;
    clicks: number;
  }) {
    const u = await prisma.user.create({
      data: {
        email: params.email,
        phone: params.phone,
        fullName: params.fullName,
        role: "INFLUENCER",
        otpVerifiedAt: past30d,
      },
    });
    const inf = await prisma.influencer.create({
      data: {
        userId: u.id,
        referralCode: params.code,
        publicAlias: params.alias,
        rankingOptIn: true,
        category: params.category,
        eligibilityStatus: params.eligibility,
        region: params.region,
        province: params.province,
        consentVersion: "VN-PRIVACY-2026.1",
        consentCapturedAt: past30d,
        bankName: "Vietcombank",
        bankAccountMasked: `VCB-****-${params.code.slice(-4)}`,
        taxCode: `8400${Math.floor(100000 + Math.random() * 899999)}`,
        linkClicks: params.clicks,
        trainingCompleted: true,
      },
    });
    await prisma.participantContract.create({
      data: {
        influencerId: inf.id,
        termsVersion: "VN-PARTICIPANT-2026.1",
        termsContentHash: sha256Hex("TERMS:VN-PARTICIPANT-2026.1"),
        status: "ACTIVE",
        acceptedAt: past30d,
        ipAddress: "113.161.72.10",
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)",
      },
    });
    return inf;
  }

  const infLinh = await seedInfluencer({
    email: "linh.tran@vn-athlete.vn",
    phone: "0909111001",
    fullName: "Trần Mỹ Linh",
    alias: "Linh Marathon HCMC",
    code: "VNLINH01",
    category: "ATHLETE",
    region: "SOUTH",
    province: "TP. Hồ Chí Minh",
    eligibility: "ELIGIBLE",
    clicks: 420,
  });

  const infMinh = await seedInfluencer({
    email: "minh.le@vn-coach.vn",
    phone: "0909111002",
    fullName: "Lê Quang Minh",
    alias: "Coach Minh Hanoi",
    code: "VNMINH02",
    category: "COACH",
    region: "NORTH",
    province: "Hà Nội",
    eligibility: "ELIGIBLE",
    clicks: 310,
  });

  const infThao = await seedInfluencer({
    email: "thao.pham@vn-fitness.vn",
    phone: "0909111003",
    fullName: "Phạm Thu Thảo",
    alias: "Thảo Triathlete ĐN",
    code: "VNTHAO03",
    category: "FITNESS_CREATOR",
    region: "CENTRAL",
    province: "Đà Nẵng",
    eligibility: "ELIGIBLE",
    clicks: 245,
  });

  const infDoctor = await seedInfluencer({
    email: "bs.bac@vn-clinic.vn",
    phone: "0909111004",
    fullName: "BS. Hoàng Quốc Bắc",
    alias: "Dr. Bắc Sports Med",
    code: "VNDRBAC04",
    category: "PHYSICIAN",
    region: "SOUTH",
    province: "TP. Hồ Chí Minh",
    eligibility: "ELIGIBLE",
    clicks: 50,
  });

  await prisma.professionalCredential.create({
    data: {
      influencerId: infDoctor.id,
      credentialType: "MEDICAL_LICENSE",
      licenseNumber: "CCHN-BYT-098877",
      issuingAuthority: "Bộ Y Tế Việt Nam",
      issuedAt: past30d,
      expiresAt: plus365d,
      verificationStatus: "VERIFIED",
      patientIncentiveBlocked: true,
    },
  });

  // Referral Edge: VNLINH01 -> VNMINH02 (single primary referrer; MLM remains OFF!)
  await prisma.referralEdge.create({
    data: {
      parentInfluencerId: infLinh.id,
      childInfluencerId: infMinh.id,
      status: "ACTIVE",
      activeChildLock: infMinh.id,
      effectiveFrom: past30d,
      changeReason: "Onboarding referral code VNLINH01",
    },
  });

  // Active Cross-Referral 70/30 Collaboration (SRS Section 5 illustrative split)
  await prisma.crossReferralCollaboration.create({
    data: {
      collabCode: "XREF-7030DEMO",
      sellerInfluencerId: infLinh.id,
      partnerInfluencerId: infMinh.id,
      sellerSharePct: dec(70),
      partnerSharePct: dec(30),
      status: "ACTIVE",
      validFrom: past30d,
      expiresAt: plus365d,
      approvedById: infMinh.userId,
    },
  });

  // 6. Active Approved Retail Affiliate Commission Plan (10% Direct Pool, 25% Hard Cap)
  await prisma.commissionPlan.create({
    data: {
      planCode: "VN-RETAIL-BASE",
      version: 1,
      nameVi: "Chính sách Hoa hồng Bán lẻ Tiêu chuẩn v1 (10%)",
      nameEn: "Standard Retail Affiliate Plan v1 (10%)",
      country: "VN",
      operatingMode: "DIRECT_AFFILIATE",
      attributionWindowDays: 30,
      holdDays: 14,
      hardAggregateCapPct: dec(25),
      uplineRatePct: dec(0),
      approvalState: "ACTIVE",
      validFrom: past30d,
      createdById: commercialAdmin.id,
      financeApproverId: financeApprover.id,
      legalApproverId: legalApprover.id,
      approverEvidenceUri: "https://vault.vn-nutrition.internal/plans/vn-retail-base-v1.pdf",
      rules: {
        create: [
          {
            ruleCode: "RETAIL-10PCT",
            version: 1,
            country: "VN",
            participantCategory: "ALL",
            productSkusCsv: "*",
            rateType: "PERCENTAGE",
            rateValue: dec(10),
            priority: 100,
            validFrom: past30d,
            approvalState: "APPROVED",
          },
        ],
      },
    },
  });

  // 7. Campaigns (1 Active fully approved, 1 Submitted awaiting Finance -> Legal)
  await prisma.campaign.create({
    data: {
      campaignCode: "CAMP-MARATHON-2026",
      version: 1,
      nameVi: "Chiến dịch Mùa Giải Marathon (+5% cho đơn từ 1.5M VND)",
      nameEn: "Marathon Season Boost (+5% above 1.5M VND cumulative)",
      country: "VN",
      startAt: past30d,
      endAt: plus365d,
      productSkusCsv: "HYDRA-0,ENERGY-40,ENDURA-80",
      targetCategoriesCsv: "*",
      targetRegionsCsv: "*",
      minNetSalesThresholdVnd: dec(1500000),
      bonusType: "PERCENTAGE",
      bonusValue: dec(5),
      budgetTotalVnd: dec(100000000),
      hardAggregateCapPct: dec(25),
      stackingGroup: "SEASONAL",
      isExclusive: false,
      priority: 20,
      approvalState: "ACTIVE",
      createdById: commercialAdmin.id,
      financeApproverId: financeApprover.id,
      financeApprovedAt: past30d,
      legalApproverId: legalApprover.id,
      legalApprovedAt: past30d,
    },
  });

  await prisma.campaign.create({
    data: {
      campaignCode: "CAMP-DALAT-TRAIL",
      version: 1,
      nameVi: "Thưởng Giải Chạy Đà Lạt Ultra Trail (+4%)",
      nameEn: "Da Lat Ultra Trail Campaign (+4%)",
      country: "VN",
      startAt: past30d,
      endAt: plus365d,
      productSkusCsv: "ENDURA-80",
      bonusType: "PERCENTAGE",
      bonusValue: dec(4),
      budgetTotalVnd: dec(40000000),
      stackingGroup: "TRAIL",
      priority: 15,
      approvalState: "SUBMITTED",
      createdById: commercialAdmin.id,
    },
  });

  await appendAuditEvent({
    actorId: legalApprover.id,
    actorRole: "LEGAL_APPROVER",
    action: "PLATFORM_BASELINE_INITIALIZED",
    entityType: "System",
    entityId: hydra0.id,
    correlationId: "seed_init_001",
    reason: "Seeded initial 4 SKUs, statutory gates (MLM OFF), and RBAC personas",
  });

  // 8. Ingest Realistic Sample Orders through the Real Engine
  // Order 1: Direct 1,000,000 VND sale for VNLINH01 -> 100,000 VND commission
  await processOrderWebhookEvent({
    correlationId: "seed_ord_1",
    event: normalizeOrderWebhook({
      event_type: "order.paid",
      provider: "generic",
      idempotency_key: "seed_idem_001",
      external_order_id: "VN-ORD-10001",
      currency: "VND",
      customer: { id: "cust_vn_01", email: "khach1@gmail.com", phone: "0912345001" },
      referral_code: "VNLINH01",
      claim_code: "CLAIM-HYDRA-01",
      shipping_amount: 30000,
      items: [{ sku: "HYDRA-0", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
    }),
  });

  // Order 2: Cross-Referral 70/30 on 1,000,000 VND -> 70,000 VND VNLINH01 + 30,000 VND VNMINH02
  await processOrderWebhookEvent({
    correlationId: "seed_ord_2",
    event: normalizeOrderWebhook({
      event_type: "order.paid",
      provider: "generic",
      idempotency_key: "seed_idem_002",
      external_order_id: "VN-ORD-10002",
      currency: "VND",
      customer: { id: "cust_vn_02", email: "khach2@gmail.com", phone: "0912345002" },
      collab_code: "XREF-7030DEMO",
      claim_code: "CLAIM-ENDURA-01",
      shipping_amount: 25000,
      items: [{ sku: "ENDURA-80", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
    }),
  });

  // Order 3: Repeat customer order for VNTHAO03 (1,500,000 VND -> triggers +5% Marathon Campaign bonus!)
  await processOrderWebhookEvent({
    correlationId: "seed_ord_3",
    event: normalizeOrderWebhook({
      event_type: "order.paid",
      provider: "generic",
      idempotency_key: "seed_idem_003",
      external_order_id: "VN-ORD-10003",
      currency: "VND",
      customer: { id: "cust_vn_01", email: "khach1@gmail.com", phone: "0912345001" },
      referral_code: "VNTHAO03",
      claim_code: "CLAIM-ENERGY-01",
      items: [{ sku: "ENERGY-40", quantity: 3, unit_price: 500000, discount_amount: 0, vat_amount: 120000 }],
    }),
  });

  // Order 4: Partial Refund on VN-ORD-10003 (500,000 VND refunded -> compensating DEBIT reversal!)
  await processOrderWebhookEvent({
    correlationId: "seed_ord_3_ref",
    event: normalizeOrderWebhook({
      event_type: "order.refunded",
      provider: "generic",
      idempotency_key: "seed_idem_003_refund",
      external_order_id: "VN-ORD-10003",
      currency: "VND",
      customer: { id: "cust_vn_01" },
      refund_amount: 500000,
      items: [],
    }),
  });

  // Order 5: Blocked Physician Patient-Referral Order (AT-06 demonstration in Compliance Queue)
  await processOrderWebhookEvent({
    correlationId: "seed_ord_physician_block",
    event: normalizeOrderWebhook({
      event_type: "order.paid",
      provider: "generic",
      idempotency_key: "seed_idem_004_doc",
      external_order_id: "VN-ORD-10004-MED",
      currency: "VND",
      is_patient_referral: true,
      customer: { id: "patient_vn_99", email: "benhnhan@gmail.com" },
      referral_code: "VNDRBAC04",
      items: [{ sku: "HYDRA-0", quantity: 1, unit_price: 500000, discount_amount: 0, vat_amount: 40000 }],
    }),
  });

  // Settle initial Finance Payout Batch so dashboards show Paid + Held + Reconciled balances
  await generatePayoutBatch({
    actorUserId: financeApprover.id,
    actorRole: "FINANCE_APPROVER",
    periodStart: past30d,
    periodEnd: now,
    currency: "VND",
    releaseAllHeldForClose: true,
    correlationId: "seed_payout_001",
  });

  // Add one fresh HELD order after batch close so Held balance is also populated on dashboards
  await processOrderWebhookEvent({
    correlationId: "seed_ord_5",
    event: normalizeOrderWebhook({
      event_type: "order.paid",
      provider: "generic",
      idempotency_key: "seed_idem_005",
      external_order_id: "VN-ORD-10005",
      currency: "VND",
      customer: { id: "cust_vn_05", email: "runner_new@gmail.com" },
      referral_code: "VNLINH01",
      items: [{ sku: "ENERGY-40", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
    }),
  });

  return {
    commercialAdmin,
    financeApprover,
    legalApprover,
    regionalMgr,
    supportUser,
    sysAdmin,
    auditor,
    infLinh,
    infMinh,
    infThao,
    infDoctor,
  };
}

if (require.main === module) {
  seedPlatform()
    .then(() => {
      console.log("✔ Seeded Vietnam Sports Nutrition Influencer Platform successfully.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}

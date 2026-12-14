export type Locale = "vi" | "en";

export const DICTIONARY = {
  vi: {
    brandTitle: "VN Sports Nutrition • Nền tảng Đại sứ & Hoa hồng",
    brandSubtitle: "Tuân thủ Nghị định 137/2026/NĐ-CP & 15/2018/NĐ-CP • Tiền tệ: VND",
    navInfluencer: "Cổng Đại sứ",
    navCentral: "Quản trị & Tài chính",
    navCompliance: "Pháp lý & Tuân thủ",
    navOnboarding: "Đăng ký Đại sứ",
    navSimulator: "Mô phỏng & Webhook",
    roleLabel: "Vai trò hiện tại",
    langToggle: "English",
    mlmGateOff: "MLM: ĐANG TẮT (Chờ giấy phép NĐ 137/2026)",
    netSales: "Doanh thu thuần đủ điều kiện",
    pendingHold: "Hoa hồng tạm giữ",
    approvedPayable: "Hoa hồng sẵn sàng chi trả",
    paidOut: "Đã thanh toán",
    qualifiedCustomers: "Khách hàng hợp lệ",
    repeatRate: "Tỷ lệ mua lại",
    conversionRate: "Tỷ lệ chuyển đổi click",
    leaderboardRank: "Xếp hạng Đại sứ",
    activeCampaigns: "Chiến dịch đang chạy",
    referralTools: "Mã giới thiệu, QR & Đồng giới thiệu",
    approvedClaims: "Nội dung & Khuyến cáo đã duyệt",
    marginAfterIncentives: "Biên lợi nhuận sau thưởng",
    commissionToSales: "Tỷ lệ Hoa hồng / Doanh thu",
    reconciliationBalanced: "Đối soát Sổ cái CÂN BẰNG (Chênh lệch = 0 ₫)",
    killSwitches: "Công tắc Ngắt khẩn cấp (Không cần deploy)",
    auditHashVerified: "Chuỗi băm Nhật ký Kiểm toán HỢP LỆ",
  },
  en: {
    brandTitle: "VN Sports Nutrition • Micro-Influencer Incentive Platform",
    brandSubtitle: "Decree 137/2026/ND-CP & 15/2018/ND-CP Fail-Closed Engine • VND",
    navInfluencer: "Influencer Hub",
    navCentral: "Central & Finance",
    navCompliance: "Legal & Compliance",
    navOnboarding: "Influencer Onboarding",
    navSimulator: "Simulator & Webhooks",
    roleLabel: "Active Role",
    langToggle: "Tiếng Việt",
    mlmGateOff: "MLM: STRICTLY OFF (Pending Decree 137/2026 Auth)",
    netSales: "Eligible Net Sales",
    pendingHold: "Held Commission",
    approvedPayable: "Payable Balance",
    paidOut: "Settled Payouts",
    qualifiedCustomers: "Qualified Customers",
    repeatRate: "Repeat Rate",
    conversionRate: "Click Conversion",
    leaderboardRank: "Leaderboard Rank",
    activeCampaigns: "Active Campaigns",
    referralTools: "Referral Link, QR & Cross-Referral Splits",
    approvedClaims: "Approved Product Claims & Creatives",
    marginAfterIncentives: "Margin After Incentives",
    commissionToSales: "Commission-to-Sales %",
    reconciliationBalanced: "Ledger Reconciliation BALANCED (Variance = VND 0)",
    killSwitches: "Emergency Runtime Kill-Switches (Zero-Deploy)",
    auditHashVerified: "Tamper-Evident Audit Hash Chain VERIFIED",
  },
} as const;

export function formatVnDateTime(
  dateInput: Date | string | null | undefined,
  locale: Locale = "vi"
): string {
  if (!dateInput) return "—";
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  return new Intl.DateTimeFormat(locale === "vi" ? "vi-VN" : "en-GB", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

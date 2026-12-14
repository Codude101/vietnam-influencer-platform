export type Role =
  | "INFLUENCER"
  | "REGIONAL_MANAGER"
  | "COMMERCIAL_ADMIN"
  | "FINANCE_APPROVER"
  | "LEGAL_APPROVER"
  | "SUPPORT"
  | "SYSTEM_ADMIN"
  | "AUDITOR";

export function maskEmail(email: string | null | undefined): string {
  if (!email) return "***";
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "***";
  if (phone.length <= 4) return "***";
  return `${phone.slice(0, 3)}****${phone.slice(-3)}`;
}

"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Award,
  CheckCircle2,
  Copy,
  QrCode,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import { DICTIONARY, formatVnDateTime, type Locale } from "@/lib/i18n";
import { formatMoney } from "@/lib/decimal";

interface Props {
  token: string;
  locale: Locale;
  influencerId?: string | null;
}

export default function InfluencerWorkspace({ token, locale, influencerId }: Props) {
  const t = DICTIONARY[locale];
  const [skuFilter, setSkuFilter] = useState<string>("");
  const [data, setData] = useState<Record<string, any> | null>(null);
  const [products, setProducts] = useState<Array<Record<string, any>>>([]);
  const [collabs, setCollabs] = useState<Array<Record<string, any>>>([]);
  const [partnerCode, setPartnerCode] = useState("");
  const [sellerShare, setSellerShare] = useState("70");
  const [partnerShare, setPartnerShare] = useState("30");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadAll = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (skuFilter) qs.set("sku", skuFilter);
      if (influencerId) qs.set("influencer_id", influencerId);

      const headers = { Authorization: `Bearer ${token}` };
      const [dashRes, prodRes, colRes] = await Promise.all([
        fetch(`/v1/me/dashboard?${qs.toString()}`, { headers }),
        fetch(`/v1/products`, { headers }),
        fetch(`/v1/cross-referrals`, { headers }),
      ]);

      if (dashRes.ok) setData(await dashRes.json());
      if (prodRes.ok) {
        const pj = await prodRes.json();
        setProducts(pj.items ?? []);
      }
      if (colRes.ok) {
        const cj = await colRes.json();
        setCollabs(cj.items ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [token, skuFilter, influencerId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const createCrossReferral = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    const res = await fetch("/v1/cross-referrals", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        partner_referral_code: partnerCode,
        seller_share_pct: Number(sellerShare),
        partner_share_pct: Number(partnerShare),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setStatusMsg(`Error: ${json.detail ?? json.title}`);
    } else {
      setStatusMsg(
        locale === "vi"
          ? `Đã tạo mã đồng giới thiệu ${json.collabCode} (chờ đối tác xác nhận)`
          : `Created collaboration ${json.collabCode} (awaiting partner acceptance)`
      );
      setPartnerCode("");
      loadAll();
    }
  };

  const acceptCollab = async (collabId: string) => {
    const res = await fetch("/v1/cross-referrals", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ collab_id: collabId }),
    });
    if (res.ok) loadAll();
  };

  const toggleRankingPrivacy = async () => {
    if (!data?.influencer) return;
    await fetch(`/v1/influencers/${data.influencer.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ranking_opt_in: !data.influencer.ranking_opt_in,
      }),
    });
    loadAll();
  };

  const requestDataExport = async () => {
    const res = await fetch("/v1/privacy", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        action: "DATA_SUBJECT_REQUEST",
        request_type: "ACCESS_EXPORT",
      }),
    });
    if (res.ok) {
      setStatusMsg(
        locale === "vi"
          ? "Đã xuất bản sao dữ liệu cá nhân theo quyền chủ thể dữ liệu (FR-022)."
          : "Personal data portability export generated and logged (FR-022)."
      );
    }
  };

  if (loading && !data) {
    return (
      <div className="p-8 text-center text-slate-500">
        {locale === "vi" ? "Đang tải bảng điều khiển Đại sứ..." : "Loading Influencer Hub..."}
      </div>
    );
  }

  if (!data?.influencer) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        {locale === "vi"
          ? "Tài khoản hiện tại không gắn hồ sơ Đại sứ. Hãy chuyển sang vai trò INFLUENCER trên thanh trên cùng để xem giao diện Đại sứ."
          : "Current role does not have a personal Influencer profile. Switch to an INFLUENCER persona in the top bar to view scoped influencer metrics."}
      </div>
    );
  }

  const { influencer, kpis, campaign_progress, leaderboard, statement } = data;

  return (
    <div className="space-y-6">
      {/* Header & Filter Bar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
              {influencer.eligibility_status}
            </span>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
              {influencer.category} • {influencer.region}
            </span>
            <span className="text-xs text-slate-500">
              Contract: {influencer.active_contract_version ?? "—"}
            </span>
          </div>
          <h2 className="mt-1 text-lg font-bold text-slate-900">
            {influencer.full_name} ({influencer.referral_code})
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by SKU"
            value={skuFilter}
            onChange={(e) => setSkuFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
          >
            <option value="">{locale === "vi" ? "Tất cả SKU" : "All 4 SKUs"}</option>
            <option value="HYDRA-0">HYDRA 0 (Sachet)</option>
            <option value="ENERGY-40">ENERGY 40 (Sachet)</option>
            <option value="ENDURA-80">ENDURA 80 (Gel)</option>
            <option value="SALT-PLUS">SALT+ (Gel)</option>
          </select>
          <button
            onClick={loadAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
          >
            <RefreshCw className="h-4 w-4" />
            {locale === "vi" ? "Làm mới" : "Refresh"}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {statusMsg}
        </div>
      )}

      {/* KPI Grid */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>{t.netSales}</span>
            <TrendingUp className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-xl font-bold tabular-nums text-slate-900">
            {formatMoney(kpis.eligible_net_sales, "VND", locale)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {kpis.verified_orders} {locale === "vi" ? "đơn hàng hợp lệ" : "verified orders"}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>{t.pendingHold}</span>
            <Wallet className="h-4 w-4 text-amber-600" />
          </div>
          <p className="mt-2 text-xl font-bold tabular-nums text-amber-700">
            {formatMoney(kpis.commission_held, "VND", locale)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {t.approvedPayable}:{" "}
            <strong className="tabular-nums text-emerald-700">
              {formatMoney(kpis.commission_payable, "VND", locale)}
            </strong>
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>{t.qualifiedCustomers}</span>
            <Users className="h-4 w-4 text-sky-600" />
          </div>
          <p className="mt-2 text-xl font-bold tabular-nums text-slate-900">
            {kpis.qualified_customers}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {kpis.new_customers} new • {kpis.repeat_customers} repeat ({kpis.click_conversion_pct}% CVR)
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>{t.leaderboardRank}</span>
            <Award className="h-4 w-4 text-indigo-600" />
          </div>
          <p className="mt-2 text-xl font-bold tabular-nums text-indigo-700">
            {kpis.rank ? `#${kpis.rank}` : "—"}{" "}
            <span className="text-sm font-normal text-slate-500">
              / {kpis.total_ranked_peers}
            </span>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {t.paidOut}: {formatMoney(kpis.commission_paid_net, "VND", locale)}
          </p>
        </div>
      </div>

      {/* Share QR + Cross-Referral Collaboration */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <QrCode className="h-4 w-4 text-emerald-600" />
            {t.referralTools}
          </div>
          <div className="mt-4 flex flex-col items-center gap-4 sm:flex-row">
            <img
              src={influencer.qr_code_data_url}
              alt={`QR Code for ${influencer.referral_code}`}
              className="h-36 w-36 rounded-xl border border-slate-200 p-1"
            />
            <div className="flex-1 space-y-2 text-sm">
              <div className="rounded-lg bg-slate-100 p-2.5 font-mono text-xs break-all text-slate-800">
                {influencer.share_url}
              </div>
              <button
                onClick={() => {
                  navigator.clipboard?.writeText(influencer.share_url);
                  setStatusMsg(
                    locale === "vi" ? "Đã sao chép liên kết giới thiệu!" : "Copied affiliate link!"
                  );
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <Copy className="h-3.5 w-3.5" />
                {locale === "vi" ? "Sao chép liên kết" : "Copy Link"}
              </button>

              <form onSubmit={createCrossReferral} className="mt-3 space-y-2 border-t border-slate-100 pt-3">
                <p className="text-xs font-semibold text-slate-700">
                  {locale === "vi"
                    ? "Tạo chia sẻ hoa hồng Đồng giới thiệu (Tổng <= 100% quỹ đơn)"
                    : "Create Cross-Referral Split (Pool total <= 100%)"}
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    required
                    placeholder={locale === "vi" ? "Mã ĐS đối tác (VD: VNMINH02)" : "Partner code (e.g. VNMINH02)"}
                    value={partnerCode}
                    onChange={(e) => setPartnerCode(e.target.value)}
                    className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                  />
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={sellerShare}
                    onChange={(e) => setSellerShare(e.target.value)}
                    className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-xs tabular-nums"
                    title="Seller %"
                  />
                  <input
                    type="number"
                    min={1}
                    max={99}
                    value={partnerShare}
                    onChange={(e) => setPartnerShare(e.target.value)}
                    className="w-16 rounded-lg border border-slate-300 px-2 py-1 text-xs tabular-nums"
                    title="Partner %"
                  />
                  <button
                    type="submit"
                    className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    {locale === "vi" ? "Tạo mã" : "Propose"}
                  </button>
                </div>
              </form>
            </div>
          </div>

          {collabs.length > 0 && (
            <div className="mt-4 space-y-1.5 border-t border-slate-100 pt-3">
              {collabs.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-xs"
                >
                  <div>
                    <span className="font-mono font-semibold text-slate-900">{c.collabCode}</span>{" "}
                    <span className="text-slate-600">
                      ({c.sellerInfluencer?.referralCode} {Number(c.sellerSharePct)}% /{" "}
                      {c.partnerInfluencer?.referralCode} {Number(c.partnerSharePct)}%)
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-medium">
                      {c.status}
                    </span>
                    {c.status === "PENDING_PARTNER" &&
                      c.partnerInfluencerId === influencer.id && (
                        <button
                          onClick={() => acceptCollab(c.id)}
                          className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] font-semibold text-white"
                        >
                          {locale === "vi" ? "Chấp nhận" : "Accept"}
                        </button>
                      )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Active Campaigns & Privacy Leaderboard */}
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <h3 className="text-sm font-semibold text-slate-900">{t.activeCampaigns}</h3>
            <div className="mt-3 space-y-3">
              {campaign_progress.length === 0 ? (
                <p className="text-xs text-slate-500">No active campaigns.</p>
              ) : (
                campaign_progress.map((cp: Record<string, any>) => (
                  <div key={cp.id} className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span>{locale === "vi" ? cp.name_vi : cp.name_en}</span>
                      <span className="text-emerald-700">
                        +{cp.bonus_value}
                        {cp.bonus_type === "PERCENTAGE" ? "%" : " VND"}
                      </span>
                    </div>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="h-full bg-emerald-600 transition-all"
                        style={{ width: `${cp.progress_pct}%` }}
                      />
                    </div>
                    <div className="mt-1 flex justify-between text-[11px] text-slate-500">
                      <span>
                        {locale === "vi" ? "Ngưỡng:" : "Threshold:"}{" "}
                        {formatMoney(cp.threshold_vnd, "VND", locale)}
                      </span>
                      <span>{cp.progress_pct}%</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                {locale === "vi"
                  ? "Bảng xếp hạng (Bảo mật thu nhập cá nhân)"
                  : "Privacy-Preserving Leaderboard (Opt-in Alias)"}
              </h3>
              <button
                onClick={toggleRankingPrivacy}
                className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                {influencer.ranking_opt_in
                  ? locale === "vi"
                    ? "Đang hiện biệt danh"
                    : "Alias Shown (Toggle)"
                  : locale === "vi"
                    ? "Đang ẩn danh"
                    : "Anonymous (Toggle)"}
              </button>
            </div>
            <div className="mt-3 divide-y divide-slate-100 text-xs">
              {leaderboard.slice(0, 5).map((row: Record<string, any>) => (
                <div
                  key={row.rank}
                  className={`flex items-center justify-between py-2 ${
                    row.is_me ? "font-bold text-emerald-800" : "text-slate-700"
                  }`}
                >
                  <span>
                    #{row.rank} {row.display_name} {row.is_me ? "(You)" : ""}
                  </span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px]">
                    {row.region} • {row.tier_badge}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Approved Product Claims Repository */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            {t.approvedClaims}
          </h3>
          <button
            onClick={requestDataExport}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50"
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {locale === "vi" ? "Xuất dữ liệu cá nhân (PDPD)" : "Export My Personal Data (FR-022)"}
          </button>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {products.map((p) => (
            <div key={p.id} className="rounded-xl border border-slate-200 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-slate-900">{p.sku}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    p.authorizationStatus === "APPROVED" && p.commercialActive
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {p.authorizationStatus}
                </span>
              </div>
              <p className="mt-1 font-medium text-slate-800">
                {locale === "vi" ? p.nameVi : p.nameEn}
              </p>
              <p className="text-[11px] text-slate-500">
                {formatMoney(p.unitPriceVnd, "VND", locale)}
              </p>
              <div className="mt-2 space-y-1 border-t border-slate-100 pt-2">
                {(p.claims ?? []).length === 0 ? (
                  <p className="text-[11px] italic text-amber-700">
                    {locale === "vi"
                      ? "Chưa có khuyến cáo quảng cáo được duyệt"
                      : "No approved advertising claims"}
                  </p>
                ) : (
                  (p.claims ?? []).map((cl: Record<string, any>) => (
                    <div key={cl.id} className="rounded bg-emerald-50 p-1.5 text-[11px] text-emerald-950">
                      <span className="font-mono font-semibold">[{cl.claimCode}]</span>{" "}
                      {locale === "vi" ? cl.approvedText : cl.approvedTextEn ?? cl.approvedText}
                    </div>
                  ))
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Scoped Immutable Commission Journal Statement */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <h3 className="text-sm font-semibold text-slate-900">
          {locale === "vi"
            ? "Sao kê Bút toán Hoa hồng Bất biến (FR-013 / FR-015)"
            : "Immutable Commission Ledger Statement (FR-013 / FR-015)"}
        </h3>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3">{locale === "vi" ? "Thời gian" : "Timestamp"}</th>
                <th className="py-2 pr-3">{locale === "vi" ? "Đơn hàng" : "Order"}</th>
                <th className="py-2 pr-3">{locale === "vi" ? "Loại bút toán" : "Entry Type"}</th>
                <th className="py-2 pr-3">{locale === "vi" ? "Quy tắc" : "Rule"}</th>
                <th className="py-2 pr-3">{locale === "vi" ? "Trạng thái" : "Status"}</th>
                <th className="py-2 text-right">{locale === "vi" ? "Số tiền (VND)" : "Amount (VND)"}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {statement.map((row: Record<string, any>) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 whitespace-nowrap text-slate-600">
                    {formatVnDateTime(row.created_at, locale)}
                  </td>
                  <td className="py-2 pr-3 font-mono font-medium text-slate-900">
                    {row.order_external_id}
                  </td>
                  <td className="py-2 pr-3">{row.entry_type}</td>
                  <td className="py-2 pr-3 font-mono text-slate-600">
                    {row.rule_code} v{row.rule_version}
                  </td>
                  <td className="py-2 pr-3">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        row.direction === "DEBIT"
                          ? "bg-rose-100 text-rose-800"
                          : row.ledger_status === "PAID_OUT"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {row.ledger_status}
                    </span>
                  </td>
                  <td
                    className={`py-2 text-right font-mono font-semibold tabular-nums ${
                      Number(row.signed_amount) < 0 ? "text-rose-600" : "text-emerald-700"
                    }`}
                  >
                    {formatMoney(row.signed_amount, "VND", locale)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

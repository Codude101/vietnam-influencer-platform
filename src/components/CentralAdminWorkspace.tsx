"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  BarChart3,
  CheckCircle,
  Download,
  FileCheck2,
  PlusCircle,
  RefreshCw,
  Scale,
} from "lucide-react";
import { DICTIONARY, type Locale } from "@/lib/i18n";
import { formatMoney } from "@/lib/decimal";
import { downloadAuthenticatedCsv } from "@/lib/download-csv";

interface Props {
  token: string;
  role: string;
  locale: Locale;
}

export default function CentralAdminWorkspace({ token, role, locale }: Props) {
  const t = DICTIONARY[locale];
  const [dash, setDash] = useState<Record<string, any> | null>(null);
  const [batches, setBatches] = useState<Array<Record<string, any>>>([]);
  const [directory, setDirectory] = useState<Array<Record<string, any>>>([]);
  const [banner, setBanner] = useState<string | null>(null);
  const [campForm, setCampForm] = useState({
    campaign_code: `CAMP-VN-${Math.floor(100 + Math.random() * 900)}`,
    name_vi: "Thưởng bứt phá Marathon TP.HCM",
    name_en: "HCMC Marathon Surge Bonus",
    product_skus_csv: "ENDURA-80,SALT-PLUS",
    bonus_type: "PERCENTAGE",
    bonus_value: "5",
    budget_total_vnd: "50000000",
    stacking_group: "RACE_SEASON",
    is_exclusive: false,
    priority: 25,
  });

  const loadData = useCallback(async () => {
    if (!token) return;
    const headers = { Authorization: `Bearer ${token}` };
    const [dRes, pRes, iRes] = await Promise.all([
      fetch("/v1/admin/dashboard", { headers }),
      fetch("/v1/payout-batches", { headers }),
      fetch("/v1/influencers?limit=12", { headers }),
    ]);
    if (dRes.ok) setDash(await dRes.json());
    if (pRes.ok) {
      const pj = await pRes.json();
      setBatches(pj.items ?? []);
    }
    if (iRes.ok) {
      const ij = await iRes.json();
      setDirectory(ij.items ?? []);
    }
  }, [token]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    setBanner(null);
    const now = new Date();
    const end = new Date(now.getTime() + 45 * 24 * 60 * 60 * 1000);
    const res = await fetch("/v1/campaigns", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ...campForm,
        start_at: now.toISOString(),
        end_at: end.toISOString(),
        priority: Number(campForm.priority),
      }),
    });
    const json = await res.json();
    if (!res.ok) {
      setBanner(`Error (${json.code}): ${json.detail}`);
    } else {
      setBanner(`Created campaign draft ${json.campaignCode}. Submit -> Finance -> Legal to activate.`);
      setCampForm((prev) => ({
        ...prev,
        campaign_code: `CAMP-VN-${Math.floor(100 + Math.random() * 900)}`,
      }));
      loadData();
    }
  };

  const submitCampaign = async (id: string) => {
    setBanner(null);
    const res = await fetch(`/v1/campaigns/${id}/submit`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    const j = await res.json();
    if (!res.ok) setBanner(`Blocked (${j.code}): ${j.detail}`);
    else {
      setBanner(`Submitted ${j.campaignCode} to Finance Approver queue.`);
      loadData();
    }
  };

  const approveCampaign = async (id: string) => {
    setBanner(null);
    const res = await fetch(`/v1/campaigns/${id}/approve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ decision: "APPROVE", reason: `Approved by ${role}` }),
    });
    const j = await res.json();
    if (!res.ok) setBanner(`Segregation / Role Gate (${j.code}): ${j.detail}`);
    else {
      setBanner(`Campaign ${j.campaignCode} transitioned to ${j.approvalState}!`);
      loadData();
    }
  };

  const settlePayoutBatch = async () => {
    setBanner(null);
    const res = await fetch("/v1/payout-batches", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ release_all_held_for_close: true }),
    });
    const j = await res.json();
    if (!res.ok) {
      setBanner(`Finance Role Required (${j.code}): ${j.detail}`);
    } else {
      setBanner(
        `Settled Payout Batch ${j.batch.batchCode} (${j.batch.payeeCount} payees, Net ${formatMoney(
          j.batch.totalNetAmount,
          "VND",
          locale
        )})`
      );
      loadData();
    }
  };

  if (!dash && role === "SUPPORT") {
    return (
      <div className="space-y-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-sm font-bold text-slate-900">
            Support Directory View (Masked PII per SRS Section 3)
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3">Code</th>
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2 pr-3">Masked Email</th>
                  <th className="py-2 pr-3">Masked Phone</th>
                  <th className="py-2 pr-3">Masked Tax ID</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {directory.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 pr-3 font-mono font-bold">{d.referral_code}</td>
                    <td className="py-2 pr-3">{d.full_name}</td>
                    <td className="py-2 pr-3 font-mono text-slate-600">{d.email}</td>
                    <td className="py-2 pr-3 font-mono text-slate-600">{d.phone}</td>
                    <td className="py-2 pr-3 font-mono text-slate-600">{d.tax_code ?? "—"}</td>
                    <td className="py-2">{d.eligibility_status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (!dash) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        {locale === "vi"
          ? "Vai trò hiện tại không có quyền xem Bảng điều khiển Trung tâm. Hãy chọn COMMERCIAL_ADMIN, FINANCE_APPROVER, LEGAL_APPROVER, REGIONAL_MANAGER hoặc AUDITOR."
          : "Current role is not authorized for Central Analytics. Switch to COMMERCIAL_ADMIN, FINANCE_APPROVER, LEGAL_APPROVER, REGIONAL_MANAGER, or AUDITOR."}
      </div>
    );
  }

  const { kpis, by_region, by_category, campaigns, top_performers, finance_reconciliation } = dash;

  return (
    <div className="space-y-6">
      {banner && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm font-medium text-indigo-950">
          {banner}
        </div>
      )}

      {/* Executive KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">{t.netSales}</p>
          <p className="mt-1.5 text-xl font-bold tabular-nums text-slate-900">
            {formatMoney(kpis.eligible_net_sales_vnd, "VND", locale)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {kpis.verified_orders} orders • Scope: {dash.region_scope}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">{t.marginAfterIncentives}</p>
          <p className="mt-1.5 text-xl font-bold tabular-nums text-emerald-700">
            {formatMoney(kpis.margin_after_incentives_vnd, "VND", locale)}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {kpis.margin_after_incentives_pct}% margin • {t.commissionToSales}:{" "}
            {kpis.commission_to_sales_pct}%
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">
            {locale === "vi" ? "Đại sứ Hoạt động / Đăng ký" : "Active / Registered"}
          </p>
          <p className="mt-1.5 text-xl font-bold tabular-nums text-slate-900">
            {kpis.active_selling_influencers} / {kpis.registered_influencers}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {t.repeatRate}: {kpis.repeat_customer_rate_pct}%
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs">
          <p className="text-xs font-medium text-slate-500">
            {locale === "vi" ? "Tổng hoa hồng ròng" : "Net Incentives Accrued"}
          </p>
          <p className="mt-1.5 text-xl font-bold tabular-nums text-indigo-700">
            {formatMoney(kpis.net_incentives_vnd, "VND", locale)}
          </p>
          <p className="mt-1 text-xs text-rose-600">
            {kpis.open_compliance_exceptions} open compliance exceptions
          </p>
        </div>
      </div>

      {/* Finance Reconciliation & Payout Batch Export (AT-13 / FR-014) */}
      {finance_reconciliation && (
        <div className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-xs">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2">
                <Scale className="h-4 w-4 text-emerald-600" />
                <h3 className="text-sm font-bold text-slate-900">
                  {locale === "vi"
                    ? "Đối soát Sổ cái Tài chính & Xuất Lô Chi trả (AT-13 / FR-014)"
                    : "Finance Double-Entry Reconciliation & Payout Batch Export (AT-13)"}
                </h3>
                {finance_reconciliation.isBalanced && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                    <CheckCircle className="h-3.5 w-3.5" />
                    {t.reconciliationBalanced}
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-600 tabular-nums">
                Journal Net ({formatMoney(finance_reconciliation.netJournalEarned, "VND", locale)}) =
                Settled Gross Payouts ({formatMoney(finance_reconciliation.settledGrossPayouts, "VND", locale)}) +
                Held ({formatMoney(finance_reconciliation.heldLiability, "VND", locale)}) + Payable (
                {formatMoney(finance_reconciliation.availablePayableLiability, "VND", locale)}) −
                Clawback Receivable ({formatMoney(finance_reconciliation.clawbackReceivable, "VND", locale)})
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={settlePayoutBatch}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <FileCheck2 className="h-4 w-4" />
                {locale === "vi"
                  ? "Duyệt & Xuất Lô Chi trả (FINANCE)"
                  : "Approve & Settle Payout Batch"}
              </button>
              <button
                onClick={loadData}
                className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50"
                title="Refresh"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
            </div>
          </div>

          {batches.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
              {batches.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() =>
                    downloadAuthenticatedCsv(
                      `/v1/payout-batches?format=csv&batch_id=${b.id}`,
                      `${b.batchCode}.csv`,
                      token
                    ).catch((err) => setBanner(err.message))
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100"
                >
                  <Download className="h-3.5 w-3.5 text-emerald-600" />
                  {b.batchCode} ({b.payeeCount} payees • Net{" "}
                  {formatMoney(b.totalNetAmount, "VND", locale)} • PIT{" "}
                  {formatMoney(b.totalTaxWithheld, "VND", locale)}) — CSV
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* No-Code Campaign Builder & Segregation-of-Duties Approval Workflow */}
      <div className="grid gap-4 lg:grid-cols-2">
        <form
          onSubmit={handleCreateCampaign}
          className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <PlusCircle className="h-4 w-4 text-indigo-600" />
            {locale === "vi"
              ? "Trình tạo Chiến dịch Không cần Code (FR-011)"
              : "No-Code Campaign Rule Builder (FR-011)"}
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <input
              value={campForm.campaign_code}
              onChange={(e) => setCampForm({ ...campForm, campaign_code: e.target.value })}
              placeholder="Campaign Code"
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
              required
            />
            <input
              value={campForm.product_skus_csv}
              onChange={(e) => setCampForm({ ...campForm, product_skus_csv: e.target.value })}
              placeholder="SKUs (* or ENDURA-80,SALT-PLUS)"
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
            />
            <input
              value={campForm.name_vi}
              onChange={(e) => setCampForm({ ...campForm, name_vi: e.target.value })}
              placeholder="Tên chiến dịch (VI)"
              className="rounded-lg border border-slate-300 px-2.5 py-1.5"
              required
            />
            <input
              value={campForm.name_en}
              onChange={(e) => setCampForm({ ...campForm, name_en: e.target.value })}
              placeholder="Campaign Name (EN)"
              className="rounded-lg border border-slate-300 px-2.5 py-1.5"
              required
            />
            <input
              value={campForm.bonus_value}
              onChange={(e) => setCampForm({ ...campForm, bonus_value: e.target.value })}
              placeholder="Bonus % (e.g. 5)"
              type="number"
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 tabular-nums"
              required
            />
            <input
              value={campForm.budget_total_vnd}
              onChange={(e) => setCampForm({ ...campForm, budget_total_vnd: e.target.value })}
              placeholder="Budget VND"
              type="number"
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 tabular-nums"
              required
            />
            <input
              value={campForm.stacking_group}
              onChange={(e) => setCampForm({ ...campForm, stacking_group: e.target.value })}
              placeholder="Stacking Group"
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
            />
            <label className="flex items-center gap-2 px-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={campForm.is_exclusive}
                onChange={(e) => setCampForm({ ...campForm, is_exclusive: e.target.checked })}
              />
              Exclusive Override
            </label>
          </div>
          <button
            type="submit"
            className="w-full rounded-lg bg-slate-900 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            {locale === "vi"
              ? "Lưu Bản nháp (Yêu cầu vai trò COMMERCIAL_ADMIN)"
              : "Save Draft Campaign (COMMERCIAL_ADMIN)"}
          </button>
        </form>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <BarChart3 className="h-4 w-4 text-emerald-600" />
            {locale === "vi"
              ? "Luồng Phê duyệt Tách biệt Nhiệm vụ (Draft → Finance → Legal)"
              : "Segregation-of-Duties Campaign Workflow (FR-012 / AT-14)"}
          </div>
          <div className="mt-3 space-y-2 text-xs">
            {campaigns.map((c: Record<string, any>) => (
              <div
                key={c.id}
                className="flex flex-col justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 p-3 sm:flex-row sm:items-center"
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-slate-900">{c.campaign_code}</span>
                    <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-800">
                      {c.approval_state}
                    </span>
                    {c.is_exclusive && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                        EXCLUSIVE
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-slate-600">
                    {locale === "vi" ? c.name_vi : c.name_en} • Budget:{" "}
                    {formatMoney(c.budget_reserved_vnd, "VND", locale)} /{" "}
                    {formatMoney(c.budget_total_vnd, "VND", locale)}
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  {c.approval_state === "DRAFT" && (
                    <button
                      onClick={() => submitCampaign(c.id)}
                      className="rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-white"
                    >
                      Submit
                    </button>
                  )}
                  {c.approval_state === "SUBMITTED" && (
                    <button
                      onClick={() => approveCampaign(c.id)}
                      className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                    >
                      Finance Approve
                    </button>
                  )}
                  {c.approval_state === "FINANCE_APPROVED" && (
                    <button
                      onClick={() => approveCampaign(c.id)}
                      className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                    >
                      Legal Activate
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Regional & Category Cohorts + Top Performers */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-sm font-bold text-slate-900">
            {locale === "vi" ? "Hiệu suất theo Vùng miền" : "Regional Performance"}
          </h3>
          <div className="mt-3 space-y-2 text-xs">
            {by_region.map((r: Record<string, any>) => (
              <div key={r.region} className="flex justify-between rounded-lg bg-slate-50 p-2.5">
                <span className="font-semibold">{r.region}</span>
                <span className="tabular-nums">
                  {formatMoney(r.eligible_net_sales_vnd, "VND", locale)} ({r.orders} orders)
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-sm font-bold text-slate-900">
            {locale === "vi" ? "Nhóm Chuyên môn Đại sứ" : "Category Cohorts"}
          </h3>
          <div className="mt-3 space-y-2 text-xs">
            {by_category.map((c: Record<string, any>) => (
              <div key={c.category} className="flex justify-between rounded-lg bg-slate-50 p-2.5">
                <span className="font-semibold">
                  {c.category} ({c.influencers})
                </span>
                <span className="tabular-nums">
                  {formatMoney(c.eligible_net_sales_vnd, "VND", locale)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-sm font-bold text-slate-900">
            {locale === "vi" ? "Top Đại sứ Doanh thu Thực" : "Top Verified Performers"}
          </h3>
          <div className="mt-3 space-y-2 text-xs">
            {top_performers.slice(0, 6).map((p: Record<string, any>) => (
              <div key={p.referral_code} className="flex justify-between rounded-lg bg-slate-50 p-2.5">
                <span>
                  #{p.rank} <strong>{p.display_name}</strong> ({p.region})
                </span>
                <span className="font-mono font-semibold tabular-nums text-emerald-700">
                  {formatMoney(p.verified_net_sales_vnd, "VND", locale)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

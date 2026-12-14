"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Lock,
  Power,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { DICTIONARY, formatVnDateTime, type Locale } from "@/lib/i18n";
import { downloadAuthenticatedCsv } from "@/lib/download-csv";

interface Props {
  token: string;
  locale: Locale;
}

export default function ComplianceWorkspace({ token, locale }: Props) {
  const t = DICTIONARY[locale];
  const [comp, setComp] = useState<Record<string, any> | null>(null);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, any>>>([]);
  const [msg, setMsg] = useState<string | null>(null);

  const loadCompliance = useCallback(async () => {
    if (!token) return;
    const headers = { Authorization: `Bearer ${token}` };
    const [cRes, aRes] = await Promise.all([
      fetch("/v1/compliance/exceptions", { headers }),
      fetch("/v1/audit-events?limit=20", { headers }),
    ]);
    if (cRes.ok) setComp(await cRes.json());
    if (aRes.ok) {
      const aj = await aRes.json();
      setAuditLogs(aj.items ?? []);
    }
  }, [token]);

  useEffect(() => {
    loadCompliance();
  }, [loadCompliance]);

  const toggleKillSwitch = async (
    targetType: string,
    targetKey: string,
    currentlyBlocked: boolean
  ) => {
    setMsg(null);
    const res = await fetch("/v1/compliance/exceptions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        action: "TOGGLE_KILL_SWITCH",
        target_type: targetType,
        target_key: targetKey,
        is_blocked: !currentlyBlocked,
        reason: !currentlyBlocked
          ? "Emergency regulatory compliance hold via Compliance Console"
          : "Compliance hold lifted after review",
      }),
    });
    const j = await res.json();
    if (!res.ok) setMsg(`RBAC Gate (${j.code}): ${j.detail}`);
    else {
      setMsg(
        `Updated Runtime Kill-Switch ${targetType}:${targetKey} -> ${
          !currentlyBlocked ? "BLOCKED (Fail-Closed)" : "ACTIVE"
        }`
      );
      loadCompliance();
    }
  };

  const toggleSkuApproval = async (sku: string, currentlyApproved: boolean) => {
    setMsg(null);
    const res = await fetch("/v1/products", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        action: "UPDATE_SKU_GATE",
        sku,
        authorization_status: currentlyApproved ? "SUSPENDED" : "APPROVED",
        commercial_active: !currentlyApproved,
        legal_classification: "SUPPLEMENTED_FOOD",
        declaration_doc_id: `VN-ATTP-2026-${sku}`,
        reason: "Updated Decree 15/2018/ND-CP food safety gate",
      }),
    });
    const j = await res.json();
    if (!res.ok) setMsg(`Legal Role Required (${j.code}): ${j.detail}`);
    else {
      setMsg(`Updated SKU ${sku} regulatory status -> ${j.authorizationStatus}`);
      loadCompliance();
    }
  };

  const resolveException = async (exceptionId: string) => {
    const res = await fetch("/v1/compliance/exceptions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        action: "RESOLVE_EXCEPTION",
        exception_id: exceptionId,
        resolution: "Verified zero payout enforced; compliance record archived",
      }),
    });
    const j = await res.json();
    if (!res.ok) setMsg(`RBAC Gate (${j.code}): ${j.detail}`);
    else loadCompliance();
  };

  if (!comp) {
    return (
      <div className="rounded-2xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        {locale === "vi"
          ? "Hãy chọn vai trò LEGAL_APPROVER, AUDITOR, SYSTEM_ADMIN hoặc FINANCE_APPROVER để truy cập Trung tâm Pháp lý & Kiểm toán."
          : "Switch to LEGAL_APPROVER, AUDITOR, SYSTEM_ADMIN, or FINANCE_APPROVER to view Compliance & Tamper-Evident Audit logs."}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {msg && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-950">
          {msg}
        </div>
      )}

      {/* Operating Modes & MLM Gate Banner (Decree 137/2026/ND-CP) */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Lock className="h-4 w-4 text-rose-600" />
              <h2 className="text-sm font-bold text-slate-900">
                {locale === "vi"
                  ? "Cổng Pháp lý Chế độ Vận hành (Nghị định 137/2026/NĐ-CP — Fail Closed)"
                  : "Statutory Operating Mode Gates (Decree 137/2026/ND-CP — Fail Closed)"}
              </h2>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                  comp.mlm_gate_status.is_active
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-rose-100 text-rose-800"
                }`}
              >
                {comp.mlm_gate_status.is_active ? "MLM AUTHORIZED" : t.mlmGateOff}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Absent, expired, or suspended authorization immediately blocks promotions and commissions without code deployment.
            </p>
          </div>
          <button
            onClick={loadCompliance}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {comp.authorizations.map((a: Record<string, any>) => (
            <div key={a.id} className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-mono font-bold text-slate-900">{a.scopeKey}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    a.authorizationStatus === "APPROVED"
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-rose-100 text-rose-800"
                  }`}
                >
                  {a.authorizationStatus}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-600">{a.decreeReference}</p>
              <p className="mt-0.5 font-mono text-[11px] text-slate-500">Ref: {a.referenceNumber}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Zero-Deploy Runtime Kill Switches + SKU / Claim Gates */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <Power className="h-4 w-4 text-rose-600" />
            {t.killSwitches}
          </div>
          <div className="mt-3 space-y-2 text-xs">
            {comp.kill_switches.map((ks: Record<string, any>) => (
              <div
                key={ks.id}
                className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 p-3"
              >
                <div>
                  <span className="font-mono font-bold text-slate-900">
                    {ks.targetType}:{ks.targetKey}
                  </span>
                  <p className="text-[11px] text-slate-500">{ks.reason ?? "Ready"}</p>
                </div>
                <button
                  onClick={() => toggleKillSwitch(ks.targetType, ks.targetKey, ks.isBlocked)}
                  className={`rounded-lg px-3 py-1 text-xs font-semibold text-white ${
                    ks.isBlocked
                      ? "bg-rose-600 hover:bg-rose-700"
                      : "bg-emerald-600 hover:bg-emerald-700"
                  }`}
                >
                  {ks.isBlocked ? "BLOCKED (Click to Enable)" : "ENABLED (Click to Block)"}
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            {locale === "vi"
              ? "Cổng Pháp lý Sản phẩm & Khuyến cáo (Nghị định 15/2018/NĐ-CP)"
              : "Product SKU & Advertising Claim Gates (FR-005 / AT-07)"}
          </div>
          <div className="mt-3 space-y-2 text-xs">
            {comp.products_and_claims.map((p: Record<string, any>) => {
              const isApproved = p.authorizationStatus === "APPROVED" && p.commercialActive;
              return (
                <div
                  key={p.id}
                  className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 p-3"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold">{p.sku}</span>
                      <span className="text-slate-700">
                        {locale === "vi" ? p.nameVi : p.nameEn}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      {p.legalClassification} • Doc: {p.declarationDocId ?? "PENDING"} • Claims:{" "}
                      {(p.claims ?? []).filter((c: any) => c.approvalStatus === "APPROVED").length}/
                      {(p.claims ?? []).length} approved
                    </p>
                  </div>
                  <button
                    onClick={() => toggleSkuApproval(p.sku, isApproved)}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold text-white ${
                      isApproved ? "bg-emerald-600" : "bg-amber-600"
                    }`}
                  >
                    {isApproved ? "APPROVED" : p.authorizationStatus}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Blocked Commissions & Compliance Exceptions Queue */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <ShieldAlert className="h-4 w-4 text-rose-600" />
          {locale === "vi"
            ? "Hàng đợi Ngoại lệ Tuân thủ & Hoa hồng Bị chặn (FR-018)"
            : "Blocked Commissions & Compliance Exception Queue (FR-018)"}
        </div>
        <div className="mt-3 space-y-2 text-xs">
          {comp.exceptions.length === 0 ? (
            <p className="text-slate-500">Zero compliance exceptions recorded.</p>
          ) : (
            comp.exceptions.slice(0, 12).map((ex: Record<string, any>) => (
              <div
                key={ex.id}
                className="flex flex-col justify-between gap-2 rounded-xl border border-slate-200 p-3 sm:flex-row sm:items-center"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-rose-100 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-800">
                      {ex.exceptionCode}
                    </span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-semibold">
                      {ex.status}
                    </span>
                    {ex.influencer && (
                      <span className="font-mono text-slate-600">
                        {ex.influencer.referralCode} ({ex.influencer.category})
                      </span>
                    )}
                    <span className="text-slate-400">{formatVnDateTime(ex.createdAt, locale)}</span>
                  </div>
                  <p className="mt-1 text-slate-800">{ex.summary}</p>
                </div>
                {ex.status === "OPEN" && (
                  <button
                    onClick={() => resolveException(ex.id)}
                    className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100"
                  >
                    Resolve
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Tamper-Evident SHA-256 Hash-Chained Audit Log */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            {comp.audit_chain_integrity.valid ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-rose-600" />
            )}
            <h3 className="text-sm font-bold text-slate-900">
              {comp.audit_chain_integrity.valid
                ? `${t.auditHashVerified} (${comp.audit_chain_integrity.checkedCount} entries)`
                : "AUDIT HASH CHAIN TAMPER DETECTED"}
            </h3>
          </div>
          <button
            type="button"
            onClick={() =>
              downloadAuthenticatedCsv(
                "/v1/audit-events?format=csv",
                `audit_log_${new Date().toISOString().slice(0, 10)}.csv`,
                token
              ).catch((err) => setMsg(err.message))
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
          >
            <Download className="h-3.5 w-3.5 text-indigo-600" />
            Export Audit CSV (FR-020)
          </button>
        </div>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3">#</th>
                <th className="py-2 pr-3">UTC Time</th>
                <th className="py-2 pr-3">Role</th>
                <th className="py-2 pr-3">Action</th>
                <th className="py-2 pr-3">Entity</th>
                <th className="py-2">SHA-256 Entry Hash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
              {auditLogs.map((log) => (
                <tr key={log.id}>
                  <td className="py-1.5 pr-3">{log.sequence}</td>
                  <td className="py-1.5 pr-3 whitespace-nowrap text-slate-500">
                    {new Date(log.createdAt).toISOString().slice(0, 19)}Z
                  </td>
                  <td className="py-1.5 pr-3">{log.actorRole}</td>
                  <td className="py-1.5 pr-3 font-semibold text-slate-900">{log.action}</td>
                  <td className="py-1.5 pr-3 text-slate-600">{log.entityType}</td>
                  <td className="py-1.5 text-emerald-700">{log.entryHash.slice(0, 20)}…</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

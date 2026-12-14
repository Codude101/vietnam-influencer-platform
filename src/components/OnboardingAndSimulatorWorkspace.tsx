"use client";

import React, { useEffect, useState } from "react";
import { Play, Send, Sparkles, UserPlus, Webhook } from "lucide-react";
import { type Locale } from "@/lib/i18n";
import { formatMoney } from "@/lib/decimal";

interface Props {
  token: string;
  locale: Locale;
  onOrderProcessed?: () => void;
}

export default function OnboardingAndSimulatorWorkspace({
  token,
  locale,
  onOrderProcessed,
}: Props) {
  const [plans, setPlans] = useState<Array<Record<string, any>>>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<string>("");
  const [simResult, setSimResult] = useState<Record<string, any> | null>(null);
  const [webhookResponse, setWebhookResponse] = useState<Record<string, any> | null>(null);

  // Onboarding Wizard State
  const [onboardForm, setOnboardForm] = useState({
    email: `athlete${Math.floor(100 + Math.random() * 900)}@vn-run.vn`,
    phone: `090${Math.floor(1000000 + Math.random() * 8999999)}`,
    full_name: "Nguyễn Minh Khoa",
    category: "ATHLETE",
    region: "SOUTH",
    referred_by_code: "VNLINH01",
  });
  const [otpChallenge, setOtpChallenge] = useState<{ id: string; code: string } | null>(null);
  const [otpInput, setOtpInput] = useState("");
  const [otpVerified, setOtpVerified] = useState(false);
  const [createdInfluencer, setCreatedInfluencer] = useState<Record<string, any> | null>(null);
  const [onboardError, setOnboardError] = useState<string | null>(null);

  // Simulator / Webhook Payload State
  const [scenarioJson, setScenarioJson] = useState<string>(() =>
    JSON.stringify(
      {
        event_type: "order.paid",
        provider: "generic",
        idempotency_key: `idem_${Date.now()}`,
        external_order_id: `VN-ORD-${Math.floor(10000 + Math.random() * 89999)}`,
        currency: "VND",
        customer: {
          id: "cust_hcmc_runner_99",
          email: "runner99@gmail.com",
          phone: "0918889999",
        },
        referral_code: "VNLINH01",
        collab_code: null,
        claim_code: "CLAIM-HYDRA-01",
        is_patient_referral: false,
        shipping_amount: 30000,
        items: [
          {
            sku: "HYDRA-0",
            quantity: 2,
            unit_price: 550000,
            discount_amount: 100000,
            vat_amount: 80000,
          },
        ],
      },
      null,
      2
    )
  );

  useEffect(() => {
    if (!token) return;
    fetch("/v1/commission-plans", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((j) => {
        setPlans(j.items ?? []);
        if (j.items?.[0]) setSelectedPlanId(j.items[0].id);
      });
  }, [token]);

  const loadPreset = (preset: string) => {
    const ordId = `VN-ORD-${Math.floor(10000 + Math.random() * 89999)}`;
    const idem = `idem_${Date.now()}`;

    if (preset === "direct_1m") {
      setScenarioJson(
        JSON.stringify(
          {
            event_type: "order.paid",
            provider: "generic",
            idempotency_key: idem,
            external_order_id: ordId,
            currency: "VND",
            customer: { id: "cust_01", email: "buyer1@vn.com" },
            referral_code: "VNLINH01",
            items: [{ sku: "HYDRA-0", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
          },
          null,
          2
        )
      );
    } else if (preset === "cross_referral_70_30") {
      setScenarioJson(
        JSON.stringify(
          {
            event_type: "order.paid",
            provider: "generic",
            idempotency_key: idem,
            external_order_id: ordId,
            currency: "VND",
            customer: { id: "cust_02", email: "trailrunner@vn.com" },
            collab_code: "XREF-7030DEMO",
            items: [{ sku: "ENDURA-80", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
          },
          null,
          2
        )
      );
    } else if (preset === "unauthorized_mlm") {
      setScenarioJson(
        JSON.stringify(
          {
            event_type: "order.paid",
            provider: "generic",
            idempotency_key: idem,
            external_order_id: ordId,
            currency: "VND",
            request_upline_evaluation: true,
            customer: { id: "cust_03", email: "cyclist@vn.com" },
            referral_code: "VNMINH02",
            items: [{ sku: "ENERGY-40", quantity: 2, unit_price: 500000, discount_amount: 0, vat_amount: 80000 }],
          },
          null,
          2
        )
      );
    } else if (preset === "physician_patient") {
      setScenarioJson(
        JSON.stringify(
          {
            event_type: "order.paid",
            provider: "generic",
            idempotency_key: idem,
            external_order_id: ordId,
            currency: "VND",
            is_patient_referral: true,
            customer: { id: "patient_88", email: "patient88@vn.com" },
            referral_code: "VNDRBAC04",
            items: [{ sku: "HYDRA-0", quantity: 1, unit_price: 500000, discount_amount: 0, vat_amount: 40000 }],
          },
          null,
          2
        )
      );
    } else if (preset === "unapproved_sku") {
      setScenarioJson(
        JSON.stringify(
          {
            event_type: "order.paid",
            provider: "generic",
            idempotency_key: idem,
            external_order_id: ordId,
            currency: "VND",
            customer: { id: "cust_05", email: "gym@vn.com" },
            referral_code: "VNLINH01",
            items: [{ sku: "SALT-PLUS", quantity: 2, unit_price: 450000, discount_amount: 0, vat_amount: 72000 }],
          },
          null,
          2
        )
      );
    }
  };

  const runDrySimulate = async () => {
    setSimResult(null);
    if (!selectedPlanId) return;
    const res = await fetch(`/v1/commission-plans/${selectedPlanId}/simulate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: scenarioJson,
    });
    setSimResult(await res.json());
  };

  const sendLiveSignedWebhook = async () => {
    setWebhookResponse(null);
    const parsed = JSON.parse(scenarioJson);
    const signRes = await fetch("/v1/orders/dev-sign", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(parsed),
    });
    const signed = await signRes.json();

    const whRes = await fetch("/v1/orders/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Timestamp": signed.timestamp,
        "X-Webhook-Signature": signed.signature,
      },
      body: signed.raw_body,
    });
    const whJson = await whRes.json();
    setWebhookResponse(whJson);
    onOrderProcessed?.();
  };

  const requestOtp = async () => {
    setOnboardError(null);
    const res = await fetch("/v1/auth/otp/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: onboardForm.email,
        channel: "SMS",
        purpose: "REGISTRATION",
      }),
    });
    const j = await res.json();
    if (res.ok) {
      setOtpChallenge({ id: j.challenge_id, code: j.dev_otp_code });
      setOtpInput(j.dev_otp_code ?? "");
    }
  };

  const verifyOtp = async () => {
    if (!otpChallenge) return;
    const res = await fetch("/v1/auth/otp/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        challenge_id: otpChallenge.id,
        target: onboardForm.email,
        code: otpInput,
      }),
    });
    if (res.ok) setOtpVerified(true);
    else {
      const err = await res.json();
      setOnboardError(err.detail);
    }
  };

  const completeRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    setOnboardError(null);
    if (!otpChallenge) return;
    const res = await fetch("/v1/influencers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...onboardForm,
        otp_challenge_id: otpChallenge.id,
        accept_contract: true,
        locale,
      }),
    });
    const j = await res.json();
    if (!res.ok) setOnboardError(`${j.code}: ${j.detail}`);
    else setCreatedInfluencer(j);
  };

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {/* Column 1: Plan Simulator & Live Signed Webhook Sandbox */}
      <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <Webhook className="h-4 w-4 text-indigo-600" />
          {locale === "vi"
            ? "Mô phỏng Kế hoạch Hoa hồng & Gửi Webhook Có chữ ký HMAC"
            : "Commission Plan Simulator & Signed Order Webhook Sandbox"}
        </div>

        <div className="flex flex-wrap gap-1.5 text-[11px]">
          <button
            onClick={() => loadPreset("direct_1m")}
            className="rounded-lg bg-slate-100 px-2.5 py-1 font-medium hover:bg-slate-200"
          >
            1. Direct 1M VND (10%)
          </button>
          <button
            onClick={() => loadPreset("cross_referral_70_30")}
            className="rounded-lg bg-emerald-50 px-2.5 py-1 font-medium text-emerald-900 hover:bg-emerald-100"
          >
            2. Cross-Referral 70/30 (AT-08)
          </button>
          <button
            onClick={() => loadPreset("unauthorized_mlm")}
            className="rounded-lg bg-rose-50 px-2.5 py-1 font-medium text-rose-900 hover:bg-rose-100"
          >
            3. Block MLM (AT-05)
          </button>
          <button
            onClick={() => loadPreset("physician_patient")}
            className="rounded-lg bg-rose-50 px-2.5 py-1 font-medium text-rose-900 hover:bg-rose-100"
          >
            4. Physician Patient (AT-06)
          </button>
          <button
            onClick={() => loadPreset("unapproved_sku")}
            className="rounded-lg bg-amber-50 px-2.5 py-1 font-medium text-amber-900 hover:bg-amber-100"
          >
            5. Pending SKU SALT+ (AT-07)
          </button>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600">
            Target Commission Plan
          </label>
          <select
            value={selectedPlanId}
            onChange={(e) => setSelectedPlanId(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
          >
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.planCode} v{p.version} ({p.operatingMode} • {p.approvalState})
              </option>
            ))}
          </select>
        </div>

        <textarea
          rows={12}
          value={scenarioJson}
          onChange={(e) => setScenarioJson(e.target.value)}
          className="w-full rounded-xl border border-slate-300 bg-slate-950 p-3 font-mono text-xs text-emerald-300"
        />

        <div className="flex flex-wrap gap-2">
          <button
            onClick={runDrySimulate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <Play className="h-3.5 w-3.5" />
            Dry-Run Simulate (/simulate)
          </button>
          <button
            onClick={sendLiveSignedWebhook}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
          >
            <Send className="h-3.5 w-3.5" />
            Fire Live HMAC Webhook (/orders/webhook)
          </button>
        </div>

        {simResult && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-xs space-y-2">
            <div className="flex justify-between font-bold text-indigo-950">
              <span>Simulation Total Commission:</span>
              <span className="font-mono tabular-nums">
                {formatMoney(simResult.totalCommissionAmount ?? 0, "VND", locale)}
              </span>
            </div>
            {(simResult.lines ?? []).map((l: any, idx: number) => (
              <div key={idx} className="rounded bg-white p-2 text-[11px] shadow-2xs">
                <strong>{l.beneficiaryReferralCode}</strong> • {l.entryType} •{" "}
                <span className="font-mono font-bold text-emerald-700">
                  {formatMoney(l.amount, "VND", locale)}
                </span>{" "}
                ({l.notes})
              </div>
            ))}
            {(simResult.complianceBlocks ?? []).map((b: any, idx: number) => (
              <div key={idx} className="rounded bg-rose-100 p-2 text-[11px] font-semibold text-rose-900">
                BLOCKED [{b.exceptionCode}]: {b.summary}
              </div>
            ))}
            <div className="space-y-0.5 text-[11px] text-slate-600">
              {(simResult.evaluationTrace ?? []).map((step: string, i: number) => (
                <div key={i}>• {step}</div>
              ))}
            </div>
          </div>
        )}

        {webhookResponse && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs">
            <p className="font-bold text-emerald-950">
              Webhook Ingested (Order: {webhookResponse.externalOrderId}) — Accrued:{" "}
              {formatMoney(webhookResponse.commissionsAccrued ?? 0, "VND", locale)}
            </p>
            {webhookResponse.idempotentReplay && (
              <p className="mt-1 font-semibold text-amber-800">
                Idempotent Replay Detected (AT-03): Zero duplicate commission entries created!
              </p>
            )}
          </div>
        )}
      </div>

      {/* Column 2: OTP Influencer Onboarding Wizard (FR-001..004) */}
      <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <UserPlus className="h-4 w-4 text-emerald-600" />
          {locale === "vi"
            ? "Đăng ký Đại sứ Mới (OTP + Hợp đồng điện tử + QR Code)"
            : "Influencer Onboarding Wizard (OTP + E-Contract + QR Code)"}
        </div>

        {onboardError && (
          <div className="rounded-lg bg-rose-50 p-3 text-xs font-medium text-rose-800">
            {onboardError}
          </div>
        )}

        <form onSubmit={completeRegistration} className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-slate-600">Full Name</label>
              <input
                value={onboardForm.full_name}
                onChange={(e) => setOnboardForm({ ...onboardForm, full_name: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                required
              />
            </div>
            <div>
              <label className="text-slate-600">Phone (VN)</label>
              <input
                value={onboardForm.phone}
                onChange={(e) => setOnboardForm({ ...onboardForm, phone: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-slate-600">Email</label>
              <input
                type="email"
                value={onboardForm.email}
                onChange={(e) => setOnboardForm({ ...onboardForm, email: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                required
              />
            </div>
            <div>
              <label className="text-slate-600">Category (FR-002)</label>
              <select
                value={onboardForm.category}
                onChange={(e) => setOnboardForm({ ...onboardForm, category: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
              >
                <option value="ATHLETE">ATHLETE</option>
                <option value="COACH">COACH</option>
                <option value="FITNESS_CREATOR">FITNESS_CREATOR</option>
                <option value="NUTRITIONIST">NUTRITIONIST</option>
                <option value="PHYSICIAN">PHYSICIAN (Incentives Restricted by Default)</option>
                <option value="CLUB_LEADER">CLUB_LEADER</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-slate-600">Region</label>
              <select
                value={onboardForm.region}
                onChange={(e) => setOnboardForm({ ...onboardForm, region: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
              >
                <option value="SOUTH">SOUTH (TP.HCM / Mekong)</option>
                <option value="NORTH">NORTH (Hà Nội / Hải Phòng)</option>
                <option value="CENTRAL">CENTRAL (Đà Nẵng / Huế)</option>
              </select>
            </div>
            <div>
              <label className="text-slate-600">Primary Referrer Code (Optional)</label>
              <input
                value={onboardForm.referred_by_code}
                onChange={(e) =>
                  setOnboardForm({ ...onboardForm, referred_by_code: e.target.value })
                }
                className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
              />
            </div>
          </div>

          {/* Step 1: OTP */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800">
                Step 1: OTP Verification (FR-001)
              </span>
              <button
                type="button"
                onClick={requestOtp}
                className="rounded-lg bg-slate-900 px-3 py-1 text-white"
              >
                Send OTP
              </button>
            </div>
            {otpChallenge && (
              <div className="flex items-center gap-2">
                <input
                  value={otpInput}
                  onChange={(e) => setOtpInput(e.target.value)}
                  placeholder="6-digit OTP"
                  className="w-32 rounded border border-slate-300 bg-white px-2.5 py-1 font-mono"
                />
                <button
                  type="button"
                  onClick={verifyOtp}
                  className="rounded-lg bg-emerald-600 px-3 py-1 font-semibold text-white"
                >
                  {otpVerified ? "Verified ✓" : "Verify Code"}
                </button>
                <span className="text-[11px] text-slate-500">
                  Dev SMS Simulator: <strong>{otpChallenge.code}</strong>
                </span>
              </div>
            )}
          </div>

          {/* Step 2: E-Contract */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-700">
            <Sparkles className="mr-1 inline h-3.5 w-3.5 text-amber-600" />
            <strong>Electronic Participant Contract (VN-PARTICIPANT-2026.1):</strong> Captures
            exact version hash, timestamp, IP/User-Agent metadata, Decree 137/2026 retail-only
            declaration, and Vietnam PDPD consent (FR-003, FR-022).
          </div>

          <button
            type="submit"
            disabled={!otpVerified}
            className="w-full rounded-lg bg-emerald-600 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
          >
            Accept E-Contract & Register Influencer
          </button>
        </form>

        {createdInfluencer && (
          <div className="flex items-center gap-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs">
            <img
              src={createdInfluencer.qr_code_data_url}
              alt="Generated QR"
              className="h-24 w-24 rounded-lg border bg-white p-1"
            />
            <div>
              <p className="font-bold text-emerald-950">
                Registered: {createdInfluencer.referral_code} ({createdInfluencer.eligibility_status})
              </p>
              <p className="mt-1 font-mono text-[11px] break-all text-emerald-900">
                {createdInfluencer.share_url}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

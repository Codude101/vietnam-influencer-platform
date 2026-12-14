"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Globe,
  LayoutDashboard,
  RotateCcw,
  Shield,
  Sliders,
  UserCheck,
} from "lucide-react";
import { DICTIONARY, type Locale } from "@/lib/i18n";
import {
  installBrowserDemoRuntimeIfStatic,
  resetBrowserDemoData,
} from "@/lib/browser-demo-runtime";
import InfluencerWorkspace from "@/components/InfluencerWorkspace";
import CentralAdminWorkspace from "@/components/CentralAdminWorkspace";
import ComplianceWorkspace from "@/components/ComplianceWorkspace";
import OnboardingAndSimulatorWorkspace from "@/components/OnboardingAndSimulatorWorkspace";

type TabKey = "influencer" | "central" | "compliance" | "simulator";

export default function HomePage() {
  const [locale, setLocale] = useState<Locale>("vi");
  const [activeTab, setActiveTab] = useState<TabKey>("central");
  const [personas, setPersonas] = useState<Array<Record<string, any>>>([]);
  const [currentUser, setCurrentUser] = useState<Record<string, any> | null>(null);
  const [token, setToken] = useState<string>("");
  const [refreshTick, setRefreshTick] = useState(0);
  const [isStaticDemo, setIsStaticDemo] = useState(false);

  const t = DICTIONARY[locale];

  const switchPersona = useCallback(async (userId: string) => {
    const res = await fetch("/v1/auth/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: userId, mfa_verified: true }),
    });
    if (res.ok) {
      const json = await res.json();
      setToken(json.access_token);
      setCurrentUser(json.user);
      if (json.user.role === "INFLUENCER") setActiveTab("influencer");
      else if (json.user.role === "LEGAL_APPROVER" || json.user.role === "AUDITOR")
        setActiveTab("compliance");
      else setActiveTab("central");
    }
  }, []);

  const bootstrapSession = useCallback(() => {
    const installed = installBrowserDemoRuntimeIfStatic();
    setIsStaticDemo(installed);
    fetch("/v1/auth/session")
      .then((r) => r.json())
      .then((j) => {
        const list = j.personas ?? [];
        setPersonas(list);
        if (list.length > 0) {
          const defaultAdmin =
            list.find((p: any) => p.role === "FINANCE_APPROVER") ??
            list.find((p: any) => p.role === "COMMERCIAL_ADMIN") ??
            list[0];
          switchPersona(defaultAdmin.id);
        }
      });
  }, [switchPersona]);

  useEffect(() => {
    bootstrapSession();
  }, [bootstrapSession]);

  const handleResetDemo = async () => {
    await resetBrowserDemoData();
    bootstrapSession();
    setRefreshTick((x) => x + 1);
  };

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Top Sticky Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-slate-950 text-white shadow-sm">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500 font-black text-slate-950">
              VN
            </div>
            <div>
              <h1 className="text-sm font-bold tracking-tight sm:text-base">{t.brandTitle}</h1>
              <p className="text-[11px] text-slate-400">{t.brandSubtitle}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Persona / RBAC Switcher */}
            <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs">
              <UserCheck className="h-3.5 w-3.5 text-emerald-400" />
              <span className="hidden text-slate-400 md:inline">{t.roleLabel}:</span>
              <select
                aria-label="Select active role persona"
                value={currentUser?.id ?? ""}
                onChange={(e) => switchPersona(e.target.value)}
                className="bg-transparent font-medium text-white focus:outline-none"
              >
                {personas.map((p) => (
                  <option key={p.id} value={p.id} className="bg-slate-900 text-white">
                    [{p.role}] {p.fullName}
                    {p.influencer ? ` (${p.influencer.referralCode})` : ""}
                  </option>
                ))}
              </select>
            </div>

            {/* Bilingual VI / EN Switcher */}
            <button
              onClick={() => setLocale((prev) => (prev === "vi" ? "en" : "vi"))}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-semibold text-emerald-300 hover:bg-slate-800"
            >
              <Globe className="h-3.5 w-3.5" />
              {t.langToggle}
            </button>

            {isStaticDemo && (
              <button
                onClick={handleResetDemo}
                title="Reset interactive client sandbox data"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {locale === "vi" ? "Đặt lại Demo" : "Reset Demo"}
              </button>
            )}
          </div>
        </div>

        {/* Mobile-First Navigation Tabs */}
        <nav className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 pb-2 text-xs font-semibold">
          <button
            onClick={() => setActiveTab("influencer")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 whitespace-nowrap transition ${
              activeTab === "influencer"
                ? "bg-emerald-500 text-slate-950"
                : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            {t.navInfluencer}
          </button>

          <button
            onClick={() => setActiveTab("central")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 whitespace-nowrap transition ${
              activeTab === "central"
                ? "bg-emerald-500 text-slate-950"
                : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            <LayoutDashboard className="h-3.5 w-3.5" />
            {t.navCentral}
          </button>

          <button
            onClick={() => setActiveTab("compliance")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 whitespace-nowrap transition ${
              activeTab === "compliance"
                ? "bg-emerald-500 text-slate-950"
                : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            <Shield className="h-3.5 w-3.5" />
            {t.navCompliance}
          </button>

          <button
            onClick={() => setActiveTab("simulator")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 whitespace-nowrap transition ${
              activeTab === "simulator"
                ? "bg-emerald-500 text-slate-950"
                : "text-slate-300 hover:bg-slate-800"
            }`}
          >
            <Sliders className="h-3.5 w-3.5" />
            {t.navSimulator} & {t.navOnboarding}
          </button>
        </nav>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-7xl px-4 py-6" key={refreshTick}>
        {!token ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            Initializing authenticated workspace...
          </div>
        ) : activeTab === "influencer" ? (
          <InfluencerWorkspace
            token={token}
            locale={locale}
            influencerId={currentUser?.influencerId}
          />
        ) : activeTab === "central" ? (
          <CentralAdminWorkspace
            token={token}
            role={currentUser?.role ?? ""}
            locale={locale}
          />
        ) : activeTab === "compliance" ? (
          <ComplianceWorkspace token={token} locale={locale} />
        ) : (
          <OnboardingAndSimulatorWorkspace
            token={token}
            locale={locale}
            onOrderProcessed={() => setRefreshTick((x) => x + 1)}
          />
        )}
      </main>
    </div>
  );
}

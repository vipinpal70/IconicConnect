"use client"

import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/src/components/ui/card";
import { fetchProfileWithCache } from "@/src/lib/profile-cache";
import { StatusBadge } from "@/src/components/StatusBadge";
import { PauseCircle, Timer, TrendingUp } from "lucide-react";
import { useRouter } from "next/navigation";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { DashboardRangeFilter } from "@/src/components/dashboard/DashboardRangeFilter";
import { DASHBOARD_RANGE_LABELS, DASHBOARD_RANGE_PHRASES, dashboardRangeQuery, type DashboardRange } from "@/src/lib/dashboard-range";
import { KpiRow } from "@/src/components/dashboard/KpiRow";
import { EMPTY_DASHBOARD_KPIS, TURNAROUND_HINT, staffKpiItems } from "@/src/components/dashboard/kpi-cards";
import type { DashboardKpis } from "@/src/lib/dashboard-kpis";
import { useLiveRefresh } from "@/src/hooks/useLiveRefresh";
import { usePollInterval } from "@/src/lib/live/client";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, LineChart, Line,
} from "recharts";

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const CHART_COLORS = [
  "hsl(158,64%,28%)", "hsl(152,60%,45%)", "hsl(38,92%,50%)",
  "hsl(200,90%,45%)", "#6366f1", "#f59e0b",
];

type Scope = "mine" | "all";

export default function Dashboard() {
  const router = useRouter();
  const poll = usePollInterval(60_000);
  // Period filter: opens on Today every visit (dashboard-changes-implement-plan.md).
  const [range, setRange] = useState<DashboardRange>("today");

  const { data: profile } = useQuery<{ fullName: string | null; role: string | null; labName: string | null }>({
    queryKey: ["my-profile"],
    queryFn: fetchProfileWithCache as any,
  });

  // "My cases" (designer or QC on the case) or every case. Designers open on their own cases, everyone else
  // on all cases (fix-dashboard-kpi-plan.md Q4); the sections wait for the profile so a designer never loads
  // the company-wide numbers first. Account managers and consultants get no switch: no screen assigns an
  // account manager to a case yet, and a case has no consultant, so their "My cases" would always be 0.
  const [scopeChoice, setScopeChoice] = useState<Scope | null>(null);
  const canPickScope = profile?.role !== "account_manager" && profile?.role !== "consultant";
  const scope: Scope = !canPickScope ? "all" : scopeChoice ?? (profile?.role === "designer" ? "mine" : "all");
  const scopeReady = profile !== undefined;

  // One request per dashboard section (each renders as its own data arrives). KPIs go first; the lower
  // sections start once they settle so the first paint isn't competing with five queries at once.
  const getSection = <T,>(url: string) => async (): Promise<T> => {
    const full = `${url}?${dashboardRangeQuery(range)}&scope=${scope}`;
    const res = await fetch(full);
    if (!res.ok) throw new Error(`Failed to fetch ${url}`);
    return res.json();
  };
  // keepPreviousData: on a period change the old numbers stay (dimmed) until the new ones arrive.
  const sectionOpts = { refetchInterval: poll, staleTime: 50_000, placeholderData: keepPreviousData };

  const kpisQuery = useQuery<DashboardKpis & { from: string }>({
    queryKey: ["ops-dashboard-kpis", range, scope],
    queryFn: getSection("/api/cases/dashboard/kpis"),
    enabled: scopeReady,
    ...sectionOpts,
  });
  const lowerEnabled = scopeReady && !kpisQuery.isPending;

  const { data: volumeData } = useQuery<{ label: string; cases: number }[]>({
    queryKey: ["ops-dashboard-volume", range, scope],
    queryFn: getSection("/api/cases/dashboard/volume"),
    enabled: lowerEnabled,
    ...sectionOpts,
  });
  const { data: breakdownData } = useQuery<{ name: string; value: number }[]>({
    queryKey: ["ops-dashboard-breakdown", range, scope],
    queryFn: getSection("/api/cases/dashboard/breakdown"),
    enabled: lowerEnabled,
    ...sectionOpts,
  });
  const { data: recentData } = useQuery<{ id: string; restoration: string; status: string; caseType: string }[]>({
    queryKey: ["ops-dashboard-recent", range, scope],
    queryFn: getSection("/api/cases/dashboard/recent"),
    enabled: lowerEnabled,
    ...sectionOpts,
  });
  useLiveRefresh([
    ["ops-dashboard-kpis"], ["ops-dashboard-volume"], ["ops-dashboard-breakdown"], ["ops-dashboard-recent"],
  ]);

  const kpis: DashboardKpis = kpisQuery.data ?? EMPTY_DASHBOARD_KPIS;
  const kpiItems = staffKpiItems(kpis, { listBase: "/cases", from: kpisQuery.data?.from, mine: scope === "mine" });
  // The red panel: every case on hold right now in the chosen scope (the same number as the On Hold card).
  const holdCount = kpis.now.hold;
  const periodPhrase = DASHBOARD_RANGE_PHRASES[range];
  const updating = kpisQuery.isPlaceholderData;

  const monthlyVolume = volumeData ?? [];
  const breakdown = (breakdownData ?? []).map((d, i) => ({ ...d, color: CHART_COLORS[i % CHART_COLORS.length] }));
  const recentCases = recentData ?? [];

  const avgTat = kpis.period.avgTatDays !== null ? kpis.period.avgTatDays.toFixed(1) : null;

  const OPS_ROLES = ["qc", "designer", "account_manager", "consultant"];
  const greetingName = !profile
    ? null
    : OPS_ROLES.includes(profile.role ?? "")
      ? "Iconic Connect"
      : profile.fullName;
  const greeting = greetingName ? `Welcome back, ${greetingName}` : "Welcome back";

  return (
    
      <div className="space-y-6 animate-fade-in">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-foreground">{greeting}</h1>
            <p className="text-muted-foreground text-xs mt-1">{scope === "mine" ? "Cases you work on as designer or QC" : "Every case, all client labs"}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {scopeReady && canPickScope && (
              <div role="group" aria-label="Whose cases" className="inline-flex h-8 rounded-md border border-input p-0.5 text-xs">
                {(["mine", "all"] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={scope === s}
                    onClick={() => setScopeChoice(s)}
                    className={`px-2.5 rounded-[5px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${scope === s ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
                  >
                    {s === "mine" ? "My cases" : "All cases"}
                  </button>
                ))}
              </div>
            )}
            <DashboardRangeFilter value={range} onChange={setRange} />
          </div>
        </div>

        {/* KPI rows: open work right now, then what was received or finished in the period */}
        <KpiRow
          title="Right now"
          subtitle="Open cases at every stage · not affected by the period"
          items={kpiItems.now}
          loading={kpisQuery.isPending}
          updating={updating}
          size="lg"
          gridClassName="grid-cols-2 md:grid-cols-4 xl:grid-cols-8"
        />
        <KpiRow
          title={DASHBOARD_RANGE_LABELS[range]}
          subtitle={`Cases received, approved or closed ${periodPhrase}`}
          items={kpiItems.period}
          loading={kpisQuery.isPending}
          updating={updating}
          size="lg"
          gridClassName="grid-cols-2 md:grid-cols-5"
        />

        {/* Charts */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card className="lg:col-span-2 shadow-card">
            <CardHeader className="pb-2">
              <CardTitle className="text-base font-medium">Case Volume</CardTitle>
            </CardHeader>
            <CardContent>
              {monthlyVolume.every((m) => m.cases === 0) ? (
                <div className="h-[260px] flex items-center justify-center text-sm text-muted-foreground">No cases received {periodPhrase}</div>
              ) : (
                <ResponsiveContainer width="100%" height={260}>
                  <BarChart data={monthlyVolume}>
                    <CartesianGrid strokeDasharray="3 3" stroke="hsl(150,18%,90%)" />
                    <XAxis dataKey="label" tick={{ fontSize: 12 }} stroke="hsl(158,12%,42%)" />
                    <YAxis tick={{ fontSize: 12 }} stroke="hsl(158,12%,42%)" allowDecimals={false} />
                    <Tooltip contentStyle={{ borderRadius: 8, border: "1px solid hsl(150,18%,90%)" }} />
                    <Bar dataKey="cases" fill="hsl(158,64%,28%)" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </CardContent>
          </Card>

          <Card className="shadow-card">
            <CardHeader className="pb-2">
              <CardTitle className="text-base font-medium">Case Breakdown by Type</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col items-center">
              {breakdown.length === 0 ? (
                <div className="h-[180px] flex items-center justify-center text-sm text-muted-foreground">No cases received {periodPhrase}</div>
              ) : (
                <>
                  <ResponsiveContainer width="100%" height={180}>
                    <PieChart>
                      <Pie data={breakdown} cx="50%" cy="50%" innerRadius={42} outerRadius={72} dataKey="value" paddingAngle={2}>
                        {breakdown.map((e, i) => <Cell key={i} fill={e.color} />)}
                      </Pie>
                      <Tooltip formatter={(v) => `${v}%`} />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs mt-2 w-full">
                    {breakdown.map((d) => (
                      <div key={d.name} className="flex items-center gap-1.5 min-w-0">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: d.color }} />
                        <span className="text-muted-foreground truncate">{d.name}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </div>

        {/* TAT / Hold alert + Recent cases */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {holdCount > 0 ? (
            <Card className="shadow-card border-red-500 bg-red-50/5 relative overflow-hidden animate-blink">
              <CardHeader className="pb-2">
                <CardTitle className="text-base font-semibold flex items-center gap-2 text-red-600">
                  <PauseCircle className="h-4 w-4 shrink-0 text-red-500" /> Cases On Hold <span className="text-xs font-normal text-red-500/80">(right now)</span>
                </CardTitle>
              </CardHeader>
              <CardContent className="h-[188px] flex flex-col justify-center items-center text-center p-4">
                <div className="bg-red-500/10 text-red-600 rounded-full p-4 mb-2">
                  <PauseCircle className="h-10 w-10 shrink-0" />
                </div>
                <p className="text-5xl font-bold text-red-600">{holdCount}</p>
                <p className="text-xs font-medium text-red-500 mt-2">Immediate Attention Required</p>
              </CardContent>
            </Card>
          ) : (
            <Card className="shadow-card">
              <CardHeader className="pb-2">
                <CardTitle className="text-base font-medium flex items-center gap-2">
                  <Timer className="h-4 w-4 text-primary" /> Average Turnaround
                </CardTitle>
              </CardHeader>
              <CardContent className="h-[188px] flex flex-col justify-center">
                {avgTat ? (
                  <div className="flex items-end gap-2">
                    <p className="text-4xl font-semibold text-foreground">{avgTat}</p>
                    <p className="text-sm text-muted-foreground pb-1.5">days avg</p>
                    <span className="ml-auto text-xs text-green-600 flex items-center gap-1 pb-1.5">
                      <TrendingUp className="h-3 w-3" /> {TURNAROUND_HINT.toLowerCase()} · cases approved {periodPhrase}
                    </span>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">No cases approved {periodPhrase}</p>
                )}
              </CardContent>
            </Card>
          )}

          <Card className="lg:col-span-2 shadow-card">
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <CardTitle className="text-base font-medium">Recent Cases</CardTitle>
              <button className="text-xs text-primary hover:underline" onClick={() => router.push("/cases")}>View all</button>
            </CardHeader>
            <CardContent className="space-y-2">
              {recentCases.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4 text-center">No case activity {periodPhrase}</p>
              ) : (
                recentCases.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between py-2 border-b border-border last:border-0 cursor-pointer hover:bg-muted/40 -mx-2 px-2 rounded"
                    onClick={() => router.push("/cases")}
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{c.id} · {c.restoration}</p>
                      <p className="text-xs text-muted-foreground truncate">{c.caseType}</p>
                    </div>
                    <StatusBadge status={c.status} />
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    
  );
}

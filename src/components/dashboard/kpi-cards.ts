import {
  Ban, CheckCircle2, ClipboardCheck, Factory, Inbox, Layers, MessageSquareWarning, PauseCircle, ScanLine, ShieldCheck,
  Timer, XCircle, type LucideIcon,
} from "lucide-react";
import type { DashboardKpis } from "@/src/lib/dashboard-kpis";
import {
  OPEN_GROUP_KEYS, STATUS_GROUP, caseListHref, type CaseListLink, type OpenGroupKey,
  type PeriodDateField,
} from "@/src/lib/case-status-groups";
import type { KpiItem } from "@/src/components/dashboard/KpiRow";

const NOW_STYLE: Record<OpenGroupKey, { icon: LucideIcon; color: string; bg: string }> = {
  new: { icon: Inbox, color: "text-blue-500", bg: "bg-blue-500/10" },
  validation: { icon: ScanLine, color: "text-cyan-500", bg: "bg-cyan-500/10" },
  design: { icon: Layers, color: "text-primary", bg: "bg-primary/10" },
  changes: { icon: MessageSquareWarning, color: "text-orange-500", bg: "bg-orange-500/10" },
  qc: { icon: ShieldCheck, color: "text-amber-500", bg: "bg-amber-500/10" },
  client_review: { icon: ClipboardCheck, color: "text-indigo-500", bg: "bg-indigo-500/10" },
  milling: { icon: Factory, color: "text-teal-600", bg: "bg-teal-500/10" },
  hold: { icon: PauseCircle, color: "text-red-500", bg: "bg-red-500/10" },
};

export const EMPTY_DASHBOARD_KPIS: DashboardKpis = {
  now: { new: 0, validation: 0, design: 0, changes: 0, qc: 0, client_review: 0, milling: 0, hold: 0 },
  period: { received: 0, delivered: 0, cancelled: 0, rejected: 0, avgTatDays: null },
};

export const TURNAROUND_HINT = "Design start → approval";

/** "2.4d", or "—" when nothing was approved in the period (Q7). */
export function formatTurnaround(days: number | null | undefined): string {
  return days === null || days === undefined ? "—" : `${days.toFixed(1)}d`;
}

interface LinkOptions {
  /** Case list page, e.g. "/admin/cases". */
  listBase: string;
  /** Start of the period (ISO), from the dashboard API. Without it the period cards don't link. */
  from: string | undefined;
  /** Add "Assigned: My Cases" (the ops dashboard's "My cases" scope). */
  mine?: boolean;
}

function linker({ listBase, from, mine }: LinkOptions) {
  const now = (status: string) => caseListHref(listBase, { status, mine } satisfies CaseListLink);
  const since = (by: PeriodDateField, status?: string) =>
    from ? caseListHref(listBase, { status, since: { at: from, by }, mine }) : undefined;
  return { now, since };
}

/** Staff cards (admin dashboard, and the ops dashboard for designers, QC and account managers). */
export function staffKpiItems(kpis: DashboardKpis, opts: LinkOptions): { now: KpiItem[]; period: KpiItem[] } {
  const link = linker(opts);
  const now: KpiItem[] = OPEN_GROUP_KEYS.map((k) => ({
    key: k,
    label: STATUS_GROUP[k].staffLabel,
    value: kpis.now[k],
    ...NOW_STYLE[k],
    href: link.now(k),
    alert: k === "hold" && kpis.now.hold > 0,
  }));
  const p = kpis.period;
  const period: KpiItem[] = [
    { key: "received", label: "Received", value: p.received, icon: Inbox, color: "text-blue-500", bg: "bg-blue-500/10", href: link.since("created") },
    { key: "delivered", label: "Delivered", value: p.delivered, icon: CheckCircle2, color: "text-emerald-600", bg: "bg-emerald-500/10", href: link.since("completed", "delivered") },
    { key: "cancelled", label: "Cancelled", value: p.cancelled, icon: XCircle, color: "text-gray-500", bg: "bg-gray-500/10", href: link.since("updated", "cancelled") },
    { key: "rejected", label: "Rejected", value: p.rejected, icon: Ban, color: "text-rose-500", bg: "bg-rose-500/10", href: link.since("updated", "rejected") },
    { key: "tat", label: "Avg. Turnaround", value: formatTurnaround(p.avgTatDays), icon: Timer, color: "text-indigo-500", bg: "bg-indigo-500/10", hint: TURNAROUND_HINT, href: link.since("completed", "delivered") },
  ];
  return { now, period };
}

/** The lab's counts as the client dashboard API returns them. */
export interface LabDashboardCounts {
  inProgress: number;
  awaitingApproval: number;
  inProduction: number;
  onHold: number;
  received: number;
  delivered: number;
  cancelled: number;
  rejected: number;
  avgTurnaround: string | null;
}

export const EMPTY_LAB_COUNTS: LabDashboardCounts = {
  inProgress: 0, awaitingApproval: 0, inProduction: 0, onHold: 0, received: 0, delivered: 0, cancelled: 0, rejected: 0, avgTurnaround: null,
};

/** Client / sub-user cards. "In Progress" is every open group still with Iconic. */
export function labKpiItems(c: LabDashboardCounts, opts: LinkOptions): { now: KpiItem[]; period: KpiItem[] } {
  const link = linker(opts);
  const now: KpiItem[] = [
    { key: "in_progress", label: "In Progress", value: c.inProgress, icon: Layers, color: "text-blue-500", bg: "bg-blue-500/10", href: link.now("in_progress"),
      hint: "From submission to QC" },
    { key: "client_review", label: STATUS_GROUP.client_review.labLabel, value: c.awaitingApproval, ...NOW_STYLE.client_review, href: link.now("client_review") },
    { key: "milling", label: STATUS_GROUP.milling.labLabel, value: c.inProduction, ...NOW_STYLE.milling, href: link.now("milling"),
      hint: "At the milling centre" },
    { key: "hold", label: STATUS_GROUP.hold.labLabel, value: c.onHold, ...NOW_STYLE.hold, href: link.now("hold"), alert: c.onHold > 0 },
  ];
  const period: KpiItem[] = [
    { key: "received", label: "Received", value: c.received, icon: Inbox, color: "text-blue-500", bg: "bg-blue-500/10", href: link.since("created") },
    { key: "delivered", label: "Delivered", value: c.delivered, icon: CheckCircle2, color: "text-emerald-500", bg: "bg-emerald-500/10", href: link.since("completed", "delivered") },
    { key: "cancelled", label: "Cancelled", value: c.cancelled, icon: XCircle, color: "text-gray-500", bg: "bg-gray-500/10", href: link.since("updated", "cancelled") },
    { key: "rejected", label: "Rejected", value: c.rejected, icon: Ban, color: "text-rose-500", bg: "bg-rose-500/10", href: link.since("updated", "rejected") },
    { key: "tat", label: "Avg. Turnaround", value: c.avgTurnaround ?? "—", icon: Timer, color: "text-indigo-500", bg: "bg-indigo-500/10", hint: TURNAROUND_HINT, href: link.since("completed", "delivered") },
  ];
  return { now, period };
}

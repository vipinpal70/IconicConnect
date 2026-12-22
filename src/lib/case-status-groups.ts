/**
 * One status → group map for every dashboard card and every case-list status filter (fix-dashboard-kpi-plan.md §7.1).
 * Each case status sits in exactly one group (checked by case-status-groups.test.ts), so the cards add up and a card
 * counts the same statuses on every portal and in the list it opens.
 * Pure: no DB or server imports, so pages use it too.
 */
import type { CaseStatus } from '@/src/lib/case-status-mapping'

export type StatusGroupKey =
  | 'new' | 'validation' | 'design' | 'changes' | 'qc' | 'client_review' | 'milling' | 'hold'
  | 'delivered' | 'cancelled' | 'rejected'

/**
 * The date that puts a finished case in a dashboard period: created_at, the day it was finished (see
 * completedDateOf) or updated_at.
 */
export type PeriodDateField = 'created' | 'completed' | 'updated'

export interface StatusGroup {
  key: StatusGroupKey
  statuses: readonly CaseStatus[]
  staffLabel: string
  labLabel: string
  /**
   * 'now': open work, counted over every case whatever the period ("Right now" row).
   * 'period': a result, counted when `periodDate` falls in the period.
   */
  kind: 'now' | 'period'
  periodDate?: PeriodDateField
}

export const STATUS_GROUPS: readonly StatusGroup[] = [
  { key: 'new', statuses: ['scan_received'], staffLabel: 'New', labLabel: 'Submitted', kind: 'now' },
  // Scan Rejected sits with validation everywhere, as the lifecycle map and the lab's label already have it (Q2).
  { key: 'validation', statuses: ['scan_verified', 'scan_not_verified'], staffLabel: 'In Validation', labLabel: 'In Validation', kind: 'now' },
  { key: 'design', statuses: ['allocated_to_designer', 'in_progress'], staffLabel: 'In Design', labLabel: 'In Design', kind: 'now' },
  // The lab asked for changes: QC reviews the request (change_requested), then the designer reworks it (client_feedback) (Q3).
  { key: 'changes', statuses: ['change_requested', 'client_feedback'], staffLabel: 'Changes Requested', labLabel: 'Changes Requested', kind: 'now' },
  { key: 'qc', statuses: ['internal_qc'], staffLabel: 'Internal QC', labLabel: 'Internal QC', kind: 'now' },
  { key: 'client_review', statuses: ['submitted_to_client'], staffLabel: 'Awaiting Client Approval', labLabel: 'Awaiting Your Approval', kind: 'now' },
  // Design + Milling and Milling Only: with a milling centre, from hand-off to dispatch. The lab sees these as
  // "In Production" (and "Dispatched"), as in case-status-mapping.ts.
  {
    key: 'milling',
    statuses: ['ready_for_milling', 'milling_in_progress', 'milling_qc', 'packaging', 'dispatched'],
    staffLabel: 'In Milling',
    labLabel: 'In Production',
    kind: 'now',
  },
  { key: 'hold', statuses: ['on_hold'], staffLabel: 'On Hold', labLabel: 'On Hold', kind: 'now' },
  // Finished: a design approved (approval stamps delivered_time and the turnaround), or a case the milling
  // centre delivered. Approved stays here on every flow: Design + Milling has no approval step unless an admin
  // loops the lab in, and a case sent to milling afterwards moves to "In Milling". When each counts in a
  // period: completedDateOf.
  { key: 'delivered', statuses: ['approved', 'delivered'], staffLabel: 'Delivered', labLabel: 'Delivered', kind: 'period', periodDate: 'completed' },
  // No cancelled_at / rejected_at column: the last update stands in for the day it closed (Q6).
  { key: 'cancelled', statuses: ['cancelled'], staffLabel: 'Cancelled', labLabel: 'Cancelled', kind: 'period', periodDate: 'updated' },
  { key: 'rejected', statuses: ['client_reject'], staffLabel: 'Rejected', labLabel: 'Rejected', kind: 'period', periodDate: 'updated' },
]

export const STATUS_GROUP = Object.fromEntries(STATUS_GROUPS.map((g) => [g.key, g])) as Record<StatusGroupKey, StatusGroup>

export const OPEN_GROUP_KEYS = ['new', 'validation', 'design', 'changes', 'qc', 'client_review', 'milling', 'hold'] as const
export type OpenGroupKey = (typeof OPEN_GROUP_KEYS)[number]

/** The lab's "In Progress" card: everything still with Iconic (not waiting on the lab, not on hold). */
export const LAB_IN_PROGRESS_GROUP_KEYS = ['new', 'validation', 'design', 'changes', 'qc'] as const

/** Designer Workload: open work a designer has to do now (Q5). */
export const DESIGNER_WORKLOAD_STATUSES: readonly CaseStatus[] = ['allocated_to_designer', 'in_progress', 'client_feedback']

export function statusesOf(...keys: readonly StatusGroupKey[]): CaseStatus[] {
  return keys.flatMap((k) => STATUS_GROUP[k].statuses)
}

/** Every open status: the cases the "Right now" cards are counted over. */
export const OPEN_STATUSES: readonly CaseStatus[] = statusesOf(...OPEN_GROUP_KEYS)

/** Every finished status (the complement of OPEN_STATUSES). */
export const FINISHED_STATUSES: readonly CaseStatus[] = statusesOf('delivered', 'cancelled', 'rejected')

export function groupOfStatus(status: string): StatusGroupKey | null {
  return STATUS_GROUPS.find((g) => (g.statuses as readonly string[]).includes(status))?.key ?? null
}

// ---------- case-list status filters ----------

export interface StatusFilterOption {
  /** Also the value of the list page's ?status= parameter (dashboard card links). */
  key: string
  label: string
  statuses: readonly CaseStatus[]
}

/** Staff lists (designer/QC/account manager list and the admin list): one option per group. */
export const STAFF_STATUS_FILTERS: readonly StatusFilterOption[] = STATUS_GROUPS.map((g) => ({
  key: g.key, label: g.staffLabel, statuses: g.statuses,
}))

/** Lab list: "In Progress" (the dashboard card) first, then one option per group with the lab's labels. */
export const LAB_STATUS_FILTERS: readonly StatusFilterOption[] = [
  { key: 'in_progress', label: 'In Progress', statuses: statusesOf(...LAB_IN_PROGRESS_GROUP_KEYS) },
  ...STATUS_GROUPS.map((g) => ({ key: g.key, label: g.labLabel, statuses: g.statuses })),
]

export function findStatusFilter(options: readonly StatusFilterOption[], key: string | null | undefined): StatusFilterOption | null {
  return (key && options.find((o) => o.key === key)) || null
}

// ---------- dashboard card → case list links ----------

/** "Since" filter carried from a dashboard card: cases whose `by` date is at or after `at`. */
export interface CaseListSince {
  at: string // ISO instant (the period's local midnight)
  by: PeriodDateField
}

export interface CaseListLink {
  status?: string // a StatusFilterOption key
  since?: CaseListSince
  mine?: boolean
}

export const PERIOD_DATE_FIELDS: readonly PeriodDateField[] = ['created', 'completed', 'updated']

export function isPeriodDateField(v: unknown): v is PeriodDateField {
  return typeof v === 'string' && (PERIOD_DATE_FIELDS as readonly string[]).includes(v)
}

/** A strict ISO instant (what Date#toISOString gives), so free text never reaches a query. */
export function parseIsoInstant(v: string | null | undefined): Date | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v)) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}

/** e.g. /cases?status=delivered&since=2026-12-21T18:30:00.000Z&sinceBy=completed */
export function caseListHref(base: string, link: CaseListLink): string {
  const p = new URLSearchParams()
  if (link.status) p.set('status', link.status)
  if (link.since) {
    p.set('since', link.since.at)
    p.set('sinceBy', link.since.by)
  }
  if (link.mine) p.set('assigned', 'mine')
  const q = p.toString()
  return q ? `${base}?${q}` : base
}

/** The list page's side of caseListHref. Unknown or malformed values are dropped. */
export function readCaseListLink(sp: URLSearchParams): CaseListLink {
  const link: CaseListLink = {}
  const status = sp.get('status')
  if (status) link.status = status
  const at = parseIsoInstant(sp.get('since'))
  const by = sp.get('sinceBy')
  if (at) link.since = { at: at.toISOString(), by: isPeriodDateField(by) ? by : 'created' }
  if (sp.get('assigned') === 'mine') link.mine = true
  return link
}

const SINCE_WORDS: Record<PeriodDateField, string> = {
  created: 'Received',
  completed: 'Approved or delivered',
  updated: 'Closed',
}

/** Chip text for a since filter, in the viewer's own time zone: "Approved since 22 Dec, 00:00". */
export function describeSince(since: CaseListSince): string {
  const when = new Date(since.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  return `${SINCE_WORDS[since.by]} since ${when}`
}

type DatedRow = {
  status?: string | null
  createdAt?: string | Date | null
  deliveredTime?: string | Date | null
  updatedAt?: string | Date | null
}

/**
 * When a case was finished, for the Delivered card and its list. An approved design: its approval time
 * (delivered_time, which also starts the turnaround). A case the milling centre delivered: delivered_time is not
 * set there, so the last update, which the milling status route stamps when it marks the case delivered. The SQL
 * side of the same rule is caseCompletedAt in dashboard-kpis.ts.
 */
export function completedDateOf(row: DatedRow): string | Date | null | undefined {
  return row.status === 'delivered' ? row.updatedAt : row.deliveredTime
}

/** The row's date a since filter compares (list rows carry status, createdAt, deliveredTime and updatedAt). */
export function rowMatchesSince(row: DatedRow, since: CaseListSince | null | undefined): boolean {
  if (!since) return true
  const value = since.by === 'completed' ? completedDateOf(row) : since.by === 'updated' ? row.updatedAt : row.createdAt
  if (!value) return false
  return new Date(value).getTime() >= new Date(since.at).getTime()
}

import { and, eq, gte, inArray, isNotNull, notInArray, or, sql, type SQL } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import type { DashboardPeriod } from '@/src/lib/dashboard-range'
import { FINISHED_STATUSES, OPEN_GROUP_KEYS, STATUS_GROUP, type OpenGroupKey } from '@/src/lib/case-status-groups'

/**
 * The KPI numbers every dashboard shows (fix-dashboard-kpi-plan.md §7.2), for one scope of cases:
 *  - now:    open cases per group, whatever the period ("Right now" row)
 *  - period: received (created_at), delivered (completed_at), cancelled and rejected (updated_at) in the period,
 *            and the average turnaround of the delivered ones.
 */
export interface DashboardKpis {
  now: Record<OpenGroupKey, number>
  period: {
    received: number
    delivered: number
    cancelled: number
    rejected: number
    /** Average turnaround in days of the cases counted in `delivered` that have one; null when none. */
    avgTatDays: number | null
  }
}

const inGroup = (key: keyof typeof STATUS_GROUP) => inArray(cases.status, [...STATUS_GROUP[key].statuses])

/** Cases a staff user works on: as designer, QC or account manager (the "My cases" scope, Q4). */
export function assignedToUser(userId: string): SQL {
  return or(eq(cases.designerId, userId), eq(cases.qcId, userId), eq(cases.accountManagerId, userId)) as SQL
}

/** @param scope extra WHERE for the cases counted (a lab, a staff user's cases); undefined = every case. */
export async function getDashboardKpis(period: DashboardPeriod, scope?: SQL): Promise<DashboardKpis> {
  const from = period.from
  const receivedInPeriod = gte(cases.createdAt, from)
  const deliveredInPeriod = and(inGroup('delivered'), gte(cases.deliveredTime, from))
  const cancelledInPeriod = and(inGroup('cancelled'), gte(cases.updatedAt, from))
  const rejectedInPeriod = and(inGroup('rejected'), gte(cases.updatedAt, from))

  const nowSelect = Object.fromEntries(
    OPEN_GROUP_KEYS.map((k) => [k, sql<number>`count(*) filter (where ${inGroup(k)})::int`]),
  ) as Record<OpenGroupKey, SQL<number>>

  const [[nowRow], [periodRow]] = await Promise.all([
    // "Not finished" = the open groups (case-status-groups.test.ts), written the way the partial indexes
    // idx_cases_client_open / idx_cases_designer_open are, so the planner can use them.
    db.select(nowSelect).from(cases).where(and(notInArray(cases.status, [...FINISHED_STATUSES]), scope)),
    db.select({
      received: sql<number>`count(*) filter (where ${receivedInPeriod})::int`,
      delivered: sql<number>`count(*) filter (where ${deliveredInPeriod})::int`,
      cancelled: sql<number>`count(*) filter (where ${cancelledInPeriod})::int`,
      rejected: sql<number>`count(*) filter (where ${rejectedInPeriod})::int`,
      avgTatMinutes: sql<string | null>`avg(${cases.tat}) filter (where ${and(deliveredInPeriod, isNotNull(cases.tat))})`,
    })
      .from(cases)
      // Only rows that can be in one of the counts; each branch has its own index.
      .where(and(scope, or(receivedInPeriod, gte(cases.deliveredTime, from), gte(cases.updatedAt, from)))),
  ])

  const now = Object.fromEntries(
    OPEN_GROUP_KEYS.map((k) => [k, Number((nowRow as Record<string, unknown> | undefined)?.[k] ?? 0)]),
  ) as Record<OpenGroupKey, number>

  const avgMinutes = periodRow?.avgTatMinutes == null ? null : Number(periodRow.avgTatMinutes)
  return {
    now,
    period: {
      received: Number(periodRow?.received ?? 0),
      delivered: Number(periodRow?.delivered ?? 0),
      cancelled: Number(periodRow?.cancelled ?? 0),
      rejected: Number(periodRow?.rejected ?? 0),
      avgTatDays: avgMinutes === null || Number.isNaN(avgMinutes) ? null : avgMinutes / 1440,
    },
  }
}

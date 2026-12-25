import { and, eq, isNotNull, ne, or, sql } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { millingCaseAssignments as a } from '@/src/db/schema/milling'

export type MonthlyCost = { month: string; designCases: number; designCost: number; millingCases: number; millingCost: number; total: number }

/**
 * What a centre charges Iconic per month (UTC), newest first, by the month the job was given. Only jobs it
 * accepted. A case cancelled before that part of the work began costs nothing.
 */
export async function getMonthlyCosts(centerId: string, months = 12): Promise<MonthlyCost[]> {
  const month = (column: typeof a.designAssignedAt | typeof a.productionAssignedAt) => sql<string>`to_char(${column}, 'YYYY-MM')`
  const part = (cost: typeof a.designCost | typeof a.productionCost) =>
    ({ cases: sql<number>`count(*)::int`, cost: sql<string>`coalesce(sum(${cost}), 0)` })
  const [design, milling] = await Promise.all([
    db.select({ month: month(a.designAssignedAt), ...part(a.designCost) }).from(a).innerJoin(cases, eq(cases.id, a.caseId))
      .where(and(eq(a.designCenterId, centerId), isNotNull(a.designAcceptedAt), or(ne(cases.status, 'cancelled'), isNotNull(cases.startTime))))
      .groupBy(month(a.designAssignedAt)),
    db.select({ month: month(a.productionAssignedAt), ...part(a.productionCost) }).from(a).innerJoin(cases, eq(cases.id, a.caseId))
      .where(and(
        eq(a.productionCenterId, centerId), isNotNull(a.millingStatus), isNotNull(a.productionAcceptedAt),
        or(ne(cases.status, 'cancelled'), ne(a.millingStatus, 'ready_for_milling')),
      ))
      .groupBy(month(a.productionAssignedAt)),
  ])
  const byMonth = new Map<string, MonthlyCost>()
  const row = (m: string) => {
    if (!byMonth.has(m)) byMonth.set(m, { month: m, designCases: 0, designCost: 0, millingCases: 0, millingCost: 0, total: 0 })
    return byMonth.get(m)!
  }
  for (const d of design) Object.assign(row(d.month), { designCases: Number(d.cases), designCost: Number(d.cost) })
  for (const m of milling) Object.assign(row(m.month), { millingCases: Number(m.cases), millingCost: Number(m.cost) })
  return [...byMonth.values()]
    .filter((m) => m.month)
    .map((m) => ({ ...m, total: Math.round((m.designCost + m.millingCost) * 100) / 100 }))
    .sort((x, y) => y.month.localeCompare(x.month))
    .slice(0, months)
}

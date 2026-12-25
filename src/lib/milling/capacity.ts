import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { millingCaseAssignments, millingCenters } from '@/src/db/schema/milling'
import { capacityOf, monthStart, type Capacity } from './capacity-view'

/**
 * This month's capacity per centre. A case counts in the month it was given to the centre for milling. A refused
 * or moved case no longer points at the centre, so it is given back; so is one cancelled before milling started.
 */
export async function getCapacity(centerIds: string[], exec: Pick<typeof db, 'select'> = db): Promise<Map<string, Capacity>> {
  if (!centerIds.length) return new Map()
  const [centers, usage] = await Promise.all([
    exec.select({ id: millingCenters.id, limit: millingCenters.monthlyCapacity }).from(millingCenters).where(inArray(millingCenters.id, centerIds)),
    exec
      .select({ id: millingCaseAssignments.productionCenterId, used: sql<number>`count(*)::int` })
      .from(millingCaseAssignments)
      .innerJoin(cases, eq(cases.id, millingCaseAssignments.caseId))
      .where(and(
        inArray(millingCaseAssignments.productionCenterId, centerIds),
        isNotNull(millingCaseAssignments.millingStatus),
        gte(millingCaseAssignments.productionAssignedAt, monthStart()),
        sql`not (${cases.status} = 'cancelled' and ${millingCaseAssignments.millingStatus} = 'ready_for_milling')`,
      ))
      .groupBy(millingCaseAssignments.productionCenterId),
  ])
  const used = new Map(usage.map((u) => [u.id, Number(u.used)]))
  return new Map(centers.map((c) => [c.id, capacityOf(c.limit, used.get(c.id) ?? 0)]))
}

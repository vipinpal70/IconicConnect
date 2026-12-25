import { eq, and } from 'drizzle-orm'
import { db } from '@/src/db'
import { millingCenters, millingServiceCatalog } from '@/src/db/schema/milling'
import type { ServiceType } from '@/src/lib/case-status-mapping'
import { getCapacity } from './capacity'
import type { Capacity } from './capacity-view'
import { caseProducts, costOf, rateOrder } from './products'

export type EligibleCenter = {
  id: string
  name: string
  /** What the centre charges Iconic for this job, and the service it is priced under. */
  cost: number
  pricedAs: string
  turnaroundDays: number | null
  capacity: Capacity
}

/**
 * The active centres that can do one part of a case: they have a service switched on that covers it, and an active
 * price for everything it needs. Designing and milling are separate jobs, so a centre that only mills can take a
 * Design + Milling case designed by someone else (final-plan.md §4).
 */
export async function getEligibleCenters(params: {
  category: string | null
  subTypeData: unknown
  serviceType: ServiceType
  leg: 'design' | 'milling'
  designCenterId?: string | null
}): Promise<EligibleCenter[]> {
  const products = caseProducts(params.category, params.subTypeData)
  if (!products.length) return []

  const rows = await db
    .select({
      id: millingCenters.id,
      name: millingCenters.name,
      enabled: millingCenters.enabledServiceTypes,
      serviceType: millingServiceCatalog.serviceType,
      category: millingServiceCatalog.category,
      subCategory: millingServiceCatalog.subCategory,
      partnerRate: millingServiceCatalog.partnerRate,
      unitType: millingServiceCatalog.unitType,
      turnaroundDays: millingServiceCatalog.turnaroundDays,
    })
    .from(millingServiceCatalog)
    .innerJoin(millingCenters, eq(millingCenters.id, millingServiceCatalog.millingCenterId))
    .where(and(eq(millingServiceCatalog.isActive, true), eq(millingCenters.active, true)))

  const byCentre = new Map<string, typeof rows>()
  for (const row of rows) byCentre.set(row.id, [...(byCentre.get(row.id) ?? []), row])
  const found: Omit<EligibleCenter, 'capacity'>[] = []
  for (const [id, all] of byCentre) {
    const rates = all.filter((r) => (r.enabled ?? []).includes(r.serviceType))
    for (const pricedAs of rateOrder(params.serviceType, params.leg, params.designCenterId === id)) {
      const cost = costOf(products, rates, pricedAs)
      if (cost === null) continue
      const main = rates.find((r) => r.serviceType === pricedAs && r.category === products[0].category && r.subCategory === products[0].subCategory)
      found.push({ id, name: all[0].name, cost, pricedAs, turnaroundDays: main?.turnaroundDays ?? null })
      break
    }
  }
  const capacity = await getCapacity(found.map((c) => c.id))
  return found
    .map((c) => ({ ...c, capacity: capacity.get(c.id)! }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

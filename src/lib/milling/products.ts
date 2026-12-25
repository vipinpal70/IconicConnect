import { mapCaseToPricingInput } from '@/src/lib/pricing'

export type CaseProduct = { category: string; subCategory: string; teeth: number; arches: number; optional?: boolean }

/**
 * What a centre makes for a case, spelled as in the price lists. An implant is priced as Robotic / Ti-Base /
 * Custom, and its crown or bridge as a second product. Add-ons are optional: a centre that hasn't priced them
 * can still take the case.
 */
export function caseProducts(category: string | null, subTypeData: unknown): CaseProduct[] {
  const data = (subTypeData ?? {}) as Record<string, unknown>
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0)
  const teeth = count(data.teeth)
  const arch = String(data.arch || data.caseType2 || 'Upper').toLowerCase()
  const arches = arch.includes('both') || arch.includes('full') ? 2 : 1
  const product = (cat: string, sub: string, units = teeth || 1): CaseProduct => ({ category: cat, subCategory: sub, teeth: units, arches })
  const addOn = (cat: string, sub: string): CaseProduct => ({ ...product(cat, sub), optional: true })

  const name = (category ?? '').trim()
  const input = mapCaseToPricingInput(name, data)
  const products: CaseProduct[] = []

  if (name === 'Implant Bars' || input?.category === 'Implants') {
    products.push(input?.category === 'Implants' ? product('Implants', input.subCategory) : product('Implant Bars', 'Implant Bars'))
    if (data.caseType2 && data.caseType2 !== 'None') {
      products.push(product('Crown & Bridge', input?.category === 'Implants' ? input.type : String(data.caseType2), count(data.crownBridgeTeeth) || 1))
    }
  } else if (input?.category === '3D Model') {
    products.push(product('3D Model', input.subCategory))
    if (input.die) products.push(addOn('3D Model', 'Die'))
    if (input.articulator) products.push(addOn('3D Model', 'Articulator'))
    if (input.drainHoles) products.push(addOn('3D Model', 'Drain Holes'))
    return products
  } else if (input) {
    products.push(product(input.category, input.category === 'Appliances' ? input.applianceType : input.subCategory))
  } else {
    return products
  }
  if (data.modelRequired === 'yes') products.push(addOn('Model', '3D Model'))
  return products
}

export type CentreRate = { serviceType: string; category: string; subCategory: string; unitType: string; partnerRate: string | number }

/** The centre's price for these products under one service, or null when a required one isn't priced. */
export function costOf(products: CaseProduct[], rates: CentreRate[], serviceType: string): number | null {
  if (!products.length) return null
  let cost = 0
  for (const p of products) {
    const rate = rates.find((r) => r.serviceType === serviceType && r.category === p.category && r.subCategory === p.subCategory)
    if (!rate) {
      if (p.optional) continue
      return null
    }
    cost += Number(rate.partnerRate) * (rate.unitType === 'per_tooth' ? p.teeth : rate.unitType === 'per_arch' ? p.arches : 1)
  }
  return Math.round(cost * 100) / 100
}

/** Which of a centre's price lists applies to a job, best match first (final-plan.md §4). */
export function rateOrder(serviceType: string, leg: 'design' | 'milling', centreAlsoDesigned = false): string[] {
  if (serviceType !== 'design_milling') return [serviceType]
  if (leg === 'design') return ['design_only', 'design_milling']
  return centreAlsoDesigned ? ['design_milling', 'milling_only'] : ['milling_only', 'design_milling']
}

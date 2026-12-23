import type { AdjustmentType, InvoiceLineItem } from '@/src/db/schema/invoice'
import { computeAdjustment, computeTotal, extractUnitCount } from '@/src/lib/invoice'
import { mapCaseToPricingInput } from '@/src/lib/pricing'

/**
 * Finds what an invoice should have charged for the products that, until 2026-12-23, were billed under another
 * product's name: Cutback, Coping, Screw Retained, In-Lay and On-Lay as Crown, Sport Guards under a name with no
 * price, and Digital Wax Up and Snap on Smile as Veneers. Used by scripts/list-undercharged-invoices.ts.
 */

export type BilledCase = { caseNumber: string; category: string; subTypeData: Record<string, unknown> | null }

export type SavedInvoice = {
  items: InvoiceLineItem[]
  subtotal: number
  taxType: AdjustmentType
  taxValue: number
  discountType: AdjustmentType
  discountValue: number
  extraChargesType: AdjustmentType
  extraChargesValue: number
}

export type WrongLine = { product: string; chargedAs: string; units: number; charged: number; correct: number; difference: number }

export type InvoiceCheck =
  | { result: 'fine' }
  | { result: 'check'; reason: string; caseNumbers: string[] }
  | { result: 'wrong'; lines: WrongLine[]; caseNumbers: string[]; subtotalDifference: number; totalDifference: number }

const money = (n: number) => Math.round(n * 100) / 100

/** The product a case was billed as before the fix. Null for categories the fix didn't touch. */
function productBeforeFix(category: string, data: Record<string, unknown>): string | null {
  const named = (...fields: string[]) => String(fields.map((f) => data[f]).find(Boolean) ?? '').toLowerCase()
  if (category === 'Crown & Bridge') {
    return named('sub_category', 'subCategory', 'caseType').includes('bridge') ? 'Bridge' : 'Crown'
  }
  if (category === 'Appliances') {
    const type = named('appliance_type', 'applianceType', 'caseType1')
    if (type.includes('spot')) return 'Spot Guards'
    if (type.includes('sport')) return 'Sports Guard'
    if (type.includes('mouth')) return 'Mouth Guards'
    return type.includes('nti') ? 'NTI' : 'Night Guards'
  }
  if (category === 'Cosmetics') {
    const type = named('sub_category', 'subCategory', 'caseType1')
    if (type.includes('digital') || type.includes('wax')) return 'Digital Wax Up'
    return type.includes('snap') ? 'Snap on Smile' : 'Veneers'
  }
  return null
}

/** The lines a case adds to an invoice: "category - product" before and after the fix, with its units. */
function caseLines(c: BilledCase): { before: string; after: string; units: number } | null {
  const data = (c.subTypeData ?? {}) as Record<string, unknown>
  const count = (v: unknown) => (Array.isArray(v) ? v.length : 0)

  // An implant's crown or bridge shares the Crown & Bridge lines. The fix didn't change these.
  const input = mapCaseToPricingInput(c.category, data)
  if (c.category.trim() === 'Implant Bars' || input?.category === 'Implants') {
    const units = count(data.crownBridgeTeeth)
    if (!data.caseType2 || data.caseType2 === 'None' || !units) return null
    const line = `Crown & Bridge - ${input?.category === 'Implants' ? input.type : data.caseType2}`
    return { before: line, after: line, units }
  }

  if (!input) return null
  const before = productBeforeFix(input.category, data)
  if (!before) return null
  const after = input.category === 'Appliances' ? input.applianceType : 'subCategory' in input ? input.subCategory : ''
  return {
    before: `${input.category} - ${before}`,
    after: `${input.category} - ${after}`,
    units: extractUnitCount(input.category === 'Crown & Bridge' ? 'per_tooth' : 'per_arch', data),
  }
}

/**
 * `prices` holds the lab's current price of each "category - product". Whether an invoice was made before or after
 * the fix is read from its saved unit counts, so a case edited since then is reported for a check by hand, not guessed.
 */
export function checkInvoice(invoice: SavedInvoice, cases: BilledCase[], prices: Map<string, number>): InvoiceCheck {
  const before = new Map<string, number>()
  const after = new Map<string, number>()
  const moved = new Map<string, { chargedAs: string; product: string; units: number }>()
  const caseNumbers: string[] = []
  const add = (map: Map<string, number>, key: string, units: number) => map.set(key, (map.get(key) ?? 0) + units)

  for (const c of cases) {
    const line = caseLines(c)
    if (!line) continue
    add(before, line.before, line.units)
    add(after, line.after, line.units)
    if (line.before === line.after) continue
    caseNumbers.push(c.caseNumber)
    const key = `${line.before} > ${line.after}`
    const known = moved.get(key)
    if (known) known.units += line.units
    else moved.set(key, { chargedAs: line.before, product: line.after, units: line.units })
  }
  if (!moved.size) return { result: 'fine' }

  const check = (reason: string): InvoiceCheck => ({ result: 'check', reason, caseNumbers })
  const involved = new Set([...moved.values()].flatMap((m) => [m.chargedAs, m.product]))
  const saved = new Map<string, { units: number; price: number }>()
  for (const item of invoice.items) {
    const milling = / \((Design \+ Milling|Milling Only)\)$/
    const name = item.category && item.subCategory
      ? `${item.category} - ${item.subCategory}`
      : item.description.replace(milling, '')
    if (!involved.has(name)) continue
    const serviceType = (item as { serviceType?: string }).serviceType
    if (milling.test(item.description) || (serviceType && serviceType !== 'design_only')) {
      return check('billed with a milling price, which the price list no longer has')
    }
    if (saved.has(name)) return check(`more than one "${name}" line`)
    saved.set(name, { units: Number(item.qty), price: Number(item.unitPrice) })
  }

  const matches = (units: Map<string, number>) =>
    [...involved].every((name) => (saved.get(name)?.units ?? 0) === (units.get(name) ?? 0))
  if (matches(after)) return { result: 'fine' }
  if (!matches(before)) return check('units on the invoice differ from its cases today')

  const lines: WrongLine[] = []
  for (const { chargedAs, product, units } of moved.values()) {
    const correct = prices.get(product)
    if (correct === undefined) return check(`no price for "${product}" in the price list`)
    const charged = saved.get(chargedAs)!.price
    lines.push({ product, chargedAs, units, charged, correct, difference: money(units * (correct - charged)) })
  }
  const subtotalDifference = money(lines.reduce((sum, l) => sum + l.difference, 0))

  const total = (subtotal: number) => computeTotal(
    subtotal,
    computeAdjustment(subtotal, invoice.taxValue, invoice.taxType),
    computeAdjustment(subtotal, invoice.discountValue, invoice.discountType),
    computeAdjustment(subtotal, invoice.extraChargesValue, invoice.extraChargesType),
  )
  const totalDifference = money(total(invoice.subtotal + subtotalDifference) - total(invoice.subtotal))
  return { result: 'wrong', lines, caseNumbers, subtotalDifference, totalDifference }
}

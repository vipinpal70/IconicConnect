import type { ShipTo } from '@/src/db/schema/case'

/**
 * What a lab can add for milling. All optional. Kept under `subTypeData.milling`, away from the fields that decide
 * the product and the price.
 */
export const MILLING_DETAIL_FIELDS = [
  { key: 'material', label: 'Material', placeholder: 'e.g. Zirconia, PMMA, Titanium' },
  { key: 'shade', label: 'Shade', placeholder: 'e.g. A2' },
  { key: 'implantSystem', label: 'Implant system', placeholder: 'e.g. Straumann BLT RC' },
  { key: 'finish', label: 'Finish', placeholder: 'e.g. Glazed, polished' },
] as const

export type MillingDetails = Partial<Record<(typeof MILLING_DETAIL_FIELDS)[number]['key'], string>>

/** Trimmed, known fields only; undefined when nothing was filled in. */
export function cleanMillingDetails(input: unknown): MillingDetails | undefined {
  const raw = (input ?? {}) as Record<string, unknown>
  const details: MillingDetails = {}
  for (const { key } of MILLING_DETAIL_FIELDS) {
    const value = typeof raw[key] === 'string' ? (raw[key] as string).trim().slice(0, 200) : ''
    if (value) details[key] = value
  }
  return Object.keys(details).length ? details : undefined
}

export const SHIP_TO_FIELDS = [
  { key: 'name', label: 'Lab or person', max: 150 },
  { key: 'phone', label: 'Phone', max: 40 },
  { key: 'address', label: 'Street address', max: 300 },
  { key: 'city', label: 'City', max: 100 },
  { key: 'state', label: 'State', max: 100 },
  { key: 'postalCode', label: 'Postal code', max: 20 },
  { key: 'country', label: 'Country', max: 100 },
] as const

/** Null when no address was given: the case then ships to the address in the lab's profile. */
export function cleanShipTo(input: unknown): ShipTo | null {
  const raw = (input ?? {}) as Record<string, unknown>
  const shipTo: ShipTo = {}
  for (const { key, max } of SHIP_TO_FIELDS) {
    const value = typeof raw[key] === 'string' ? (raw[key] as string).trim().slice(0, max) : ''
    if (value) shipTo[key] = value
  }
  return shipTo.address || shipTo.city || shipTo.postalCode ? shipTo : null
}

/** A calendar day, "YYYY-MM-DD". Empty clears it (null); undefined means it is not a date. */
export function cleanDay(input: unknown): string | null | undefined {
  if (input === null || input === '') return null
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input)) return undefined
  const date = new Date(`${input}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(input) ? input : undefined
}

/** The case's own data with its milling details cleaned; they are dropped from a case that is not milled. */
export function withCleanMillingDetails<T extends Record<string, unknown>>(subTypeData: T, milled: boolean): T {
  const { milling, ...rest } = subTypeData
  const details = milled ? cleanMillingDetails(milling) : undefined
  return (details ? { ...rest, milling: details } : rest) as unknown as T
}

export function millingDetailList(subTypeData: unknown): { label: string; value: string }[] {
  const details = cleanMillingDetails((subTypeData as { milling?: unknown } | null)?.milling) ?? {}
  return MILLING_DETAIL_FIELDS.flatMap(({ key, label }) => (details[key] ? [{ label, value: details[key]! }] : []))
}

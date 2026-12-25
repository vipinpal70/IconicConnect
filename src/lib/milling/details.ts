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

export function millingDetailList(subTypeData: unknown): { label: string; value: string }[] {
  const details = cleanMillingDetails((subTypeData as { milling?: unknown } | null)?.milling) ?? {}
  return MILLING_DETAIL_FIELDS.flatMap(({ key, label }) => (details[key] ? [{ label, value: details[key]! }] : []))
}

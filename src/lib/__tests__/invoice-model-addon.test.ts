import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ cases: [] as unknown[] }))

// Case rows resolve from `.where()`; price lookups go through `.leftJoin()` and cost 10 each.
vi.mock('@/src/db', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: async () => state.cases,
        leftJoin: () => ({ where: () => ({ limit: async () => [{ price: '10.00', defaultPrice: '10.00' }] }) }),
      }),
    }),
  },
}))

import { buildInvoiceItems } from '../invoice'

const model = {
  category: '3D Model',
  subTypeData: { caseType1: 'Quad Model', caseType2: 'Hollow', articulator: 'Yes', teeth: [], modelRequired: 'yes' },
}
const crown = { category: 'Crown & Bridge', subTypeData: { caseType: 'Crown', teeth: [3], modelRequired: 'yes' } }
const build = async (...rows: unknown[]) => {
  state.cases = rows
  const { items, subtotal } = await buildInvoiceItems('client', ['case'])
  return { lines: items.map((i) => `${i.description} x${i.qty}`), subtotal }
}

describe('"Model Required?" invoice add-on', () => {
  beforeEach(() => { state.cases = [] })

  it('is not charged on a 3D Model case that saved a hidden "yes"', async () => {
    expect(await build(model)).toEqual({
      lines: ['3D Model - Quad Model x1', '3D Model - Articulator x1'],
      subtotal: 20,
    })
  })

  it('is still charged on other categories', async () => {
    const { lines, subtotal } = await build(crown)
    expect(lines).toContain('Model - 3D Model x1')
    expect(subtotal).toBe(20)
  })

  it('counts only the other categories on a mixed invoice', async () => {
    const { lines, subtotal } = await build(model, crown)
    expect(lines).toContain('Model - 3D Model x1')
    expect(subtotal).toBe(40)
  })
})

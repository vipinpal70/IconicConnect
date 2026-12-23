import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

const state = vi.hoisted(() => ({
  cases: [] as unknown[],
  // The lab's price list: "category:subCategory" -> its own price (null = none set) and the default
  priceList: new Map<string, { price: string | null; defaultPrice: string }>(),
}))

// Prices are found by the category and product name in the query, as in the real price list.
vi.mock('@/src/db', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: async () => state.cases,
        leftJoin: () => ({
          where: (condition: SQL) => ({
            limit: async () => {
              const [category, subCategory] = new PgDialect().sqlToQuery(condition).params
              const row = state.priceList.get(`${category}:${subCategory}`)
              return row ? [row] : []
            },
          }),
        }),
      }),
    }),
  },
}))

import { buildInvoiceItems } from '../invoice'
import { CASE_HIERARCHY } from '../case-hierarchy'

const build = async (category: string, subTypeData: Record<string, unknown>) => {
  state.cases = [{ category, subTypeData, serviceType: 'design_only' }]
  return buildInvoiceItems('lab', ['case'])
}

// Every product a lab can order, saved the way the case forms save it, each with its own price
const products = Object.entries(CASE_HIERARCHY).flatMap(([category, { fields }]) => {
  const field = fields.find((f) => f.name === 'caseType' || f.name === 'caseType1')!
  return field.options.map((product) => ({ category, field: field.name, product }))
}).map((p, i) => ({ ...p, price: 11 + i }))

describe('invoice price of each product', () => {
  beforeEach(() => {
    state.priceList = new Map(products.map((p) => [
      `${p.category}:${p.product}`, { price: p.price.toFixed(2), defaultPrice: '1.00' },
    ]))
  })

  it.each(products)('charges the lab\'s own price for $category - $product', async ({ category, field, product, price }) => {
    const { items, subtotal } = await build(category, { [field]: product, teeth: [3], modelRequired: 'no' })
    expect(items).toEqual([expect.objectContaining({ category, subCategory: product, qty: 1, unitPrice: price })])
    expect(subtotal).toBe(price)
  })

  it('uses the default price when the lab has none of its own', async () => {
    state.priceList.set('Crown & Bridge:On-Lay', { price: null, defaultPrice: '20.00' })
    expect((await build('Crown & Bridge', { caseType: 'On-Lay', teeth: [3, 4] })).subtotal).toBe(40)
  })

  it('charges older spellings under the current product name', async () => {
    const name = async (category: string, data: Record<string, unknown>) => (await build(category, data)).items[0].subCategory
    expect(await name('Crown & Bridge', { caseType: 'Onlay', teeth: [3] })).toBe('On-Lay')
    expect(await name('Crown & Bridges', { sub_category: 'bridge', teeth: [3] })).toBe('Bridge')
    expect(await name('Crown & Bridge', { teeth: [3] })).toBe('Crown')
    for (const old of ['Sports Guard', 'Spot Guards']) {
      expect(await name('Appliance', { caseType1: old, arch: 'Upper' })).toBe('Sport Guards')
    }
  })
})

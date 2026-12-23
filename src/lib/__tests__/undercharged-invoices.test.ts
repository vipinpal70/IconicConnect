import { describe, expect, it, vi } from 'vitest'

vi.mock('@/src/db', () => ({ db: {} }))

import { checkInvoice, type BilledCase, type SavedInvoice } from '../undercharged-invoices'

const prices = new Map([
  ['Crown & Bridge - Crown', 4], ['Crown & Bridge - On-Lay', 7], ['Crown & Bridge - Coping', 3],
  ['Appliances - Sport Guards', 8], ['Cosmetics - Veneers', 5], ['Cosmetics - Snap on Smile', 9],
])
const line = (name: string, qty: number, unitPrice: number) =>
  ({ sno: 1, description: name, qty, unitPrice, totalPrice: qty * unitPrice })
const invoice = (items: SavedInvoice['items'], extra: Partial<SavedInvoice> = {}): SavedInvoice => ({
  items,
  subtotal: items.reduce((t, i) => t + i.totalPrice, 0),
  taxType: 'percent', taxValue: 0, discountType: 'percent', discountValue: 0, extraChargesType: 'fixed', extraChargesValue: 0,
  ...extra,
})
const kase = (caseNumber: string, category: string, subTypeData: Record<string, unknown>): BilledCase => ({ caseNumber, category, subTypeData })
const crown = kase('C-1', 'Crown & Bridge', { caseType: 'Crown', teeth: [1, 2] })
const onLay = kase('C-2', 'Crown & Bridge', { caseType: 'On-Lay', teeth: [3, 4, 5] })

describe('checkInvoice', () => {
  it('finds an On-Lay charged as a Crown, sharing the line with real crowns', () => {
    expect(checkInvoice(invoice([line('Crown & Bridge - Crown', 5, 4)]), [crown, onLay], prices)).toEqual({
      result: 'wrong', caseNumbers: ['C-2'], subtotalDifference: 9, totalDifference: 9,
      lines: [{ product: 'Crown & Bridge - On-Lay', chargedAs: 'Crown & Bridge - Crown', units: 3, charged: 4, correct: 7, difference: 9 }],
    })
  })

  it('uses the price saved on the invoice, not the Crown price today', () => {
    expect(checkInvoice(invoice([line('Crown & Bridge - Crown', 3, 6)]), [onLay], prices)).toMatchObject({ subtotalDifference: 3 })
  })

  it.each([
    ['Sport Guards', 'Sports Guard'],
    ['Spot Guards', 'Spot Guards'],
  ])('finds %s charged $0, for both arches', (caseType1, billedAs) => {
    const c = kase('C-3', 'Appliances', { caseType1, caseType2: 'Both Arches' })
    expect(checkInvoice(invoice([line(`Appliances - ${billedAs}`, 2, 0)]), [c], prices)).toMatchObject({ result: 'wrong', totalDifference: 16 })
  })

  it('finds Snap on Smile charged as Veneers', () => {
    const c = kase('C-4', 'Cosmetics', { caseType: 'Snap on Smile', caseType2: 'Upper' })
    expect(checkInvoice(invoice([line('Cosmetics - Veneers', 1, 5)]), [c], prices)).toMatchObject({ totalDifference: 4 })
  })

  it('reports an overcharge as a negative amount', () => {
    const c = kase('C-5', 'Crown & Bridge', { caseType: 'Coping', teeth: [1, 2] })
    expect(checkInvoice(invoice([line('Crown & Bridge - Crown', 2, 4)]), [c], prices)).toMatchObject({ totalDifference: -2 })
  })

  it('applies percent tax and discount to the difference, but not fixed charges', () => {
    const inv = invoice([line('Crown & Bridge - Crown', 3, 4)], { taxValue: 10, discountValue: 20, extraChargesValue: 5 })
    expect(checkInvoice(inv, [onLay], prices)).toMatchObject({ subtotalDifference: 9, totalDifference: 8.1 })
  })

  it('leaves out invoices made after the fix, and invoices without these products', () => {
    const fixed = invoice([line('Crown & Bridge - Crown', 2, 4), line('Crown & Bridge - On-Lay', 3, 7)])
    expect(checkInvoice(fixed, [crown, onLay], prices)).toEqual({ result: 'fine' })
    expect(checkInvoice(invoice([line('Crown & Bridge - Crown', 2, 4)]), [crown], prices)).toEqual({ result: 'fine' })
  })

  it("isn't misled by the On-Lay line of an implant", () => {
    const implant = kase('C-6', 'Implants', { caseType1: 'Custom', teeth: [8], caseType2: 'On-Lay', crownBridgeTeeth: [8] })
    const inv = invoice([line('Crown & Bridge - Crown', 3, 4), line('Crown & Bridge - On-Lay', 1, 7)])
    expect(checkInvoice(inv, [onLay, implant], prices)).toMatchObject({ result: 'wrong', totalDifference: 9 })
  })

  it.each([
    ['the case changed since', [line('Crown & Bridge - Crown', 2, 4)], prices, 'units on the invoice differ'],
    ['the product has no price', [line('Crown & Bridge - Crown', 3, 4)], new Map<string, number>(), 'no price for'],
    ['the price included milling', [line('Crown & Bridge - Crown (Design + Milling)', 3, 40)], prices, 'milling price'],
  ])('asks for a check by hand when %s', (_, items, priceList, reason) => {
    expect(checkInvoice(invoice(items), [onLay], priceList)).toMatchObject({ result: 'check', reason: expect.stringContaining(reason) })
  })
})

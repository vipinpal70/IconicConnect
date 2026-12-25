import { describe, expect, it } from 'vitest'
import { chargeShare, checkMillingAssignment, isBillable, isDesignReleasedToLab, nextMillingStep } from '../case-rules'
import { capacityOf, monthStart } from '../milling/capacity-view'
import { addWorkingDays, expectedDate } from '../milling/due-date'
import { caseProducts, costOf, rateOrder, type CentreRate } from '../milling/products'

describe('case rules', () => {
  it('shows the lab the design of a milled case only after delivery', () => {
    expect(isDesignReleasedToLab('design_only', 'submitted_to_client')).toBe(true)
    expect(isDesignReleasedToLab('design_only', 'internal_qc')).toBe(false)
    expect(isDesignReleasedToLab('design_milling', 'dispatched')).toBe(false)
    expect(isDesignReleasedToLab('milling_only', 'delivered')).toBe(true)
  })

  it('bills milled cases after delivery and cancelled ones only with a charge', () => {
    expect(isBillable({ serviceType: 'design_only', status: 'approved' })).toBe(true)
    expect(isBillable({ serviceType: 'design_milling', status: 'approved' })).toBe(false)
    expect(isBillable({ serviceType: 'design_milling', status: 'delivered' })).toBe(true)
    expect(isBillable({ serviceType: 'milling_only', status: 'cancelled' })).toBe(false)
    expect(isBillable({ serviceType: 'milling_only', status: 'cancelled', chargePercent: 0 })).toBe(false)
    expect(isBillable({ serviceType: 'milling_only', status: 'cancelled', chargePercent: 40 })).toBe(true)
    expect(chargeShare({ status: 'cancelled', chargePercent: 40 })).toBe(0.4)
    expect(chargeShare({ status: 'delivered' })).toBe(1)
    expect(chargeShare({ status: 'delivered', chargePercent: 0 })).toBe(0)
  })

  it('moves milling one step at a time', () => {
    expect(nextMillingStep('ready_for_milling')).toBe('milling_in_progress')
    expect(nextMillingStep('dispatched')).toBe('delivered')
    expect(nextMillingStep('delivered')).toBeNull()
    expect(nextMillingStep(null)).toBeNull()
  })

  it('allows a milling assignment only at the right point', () => {
    const dm = { serviceType: 'design_milling' as const, qcComplete: true }
    expect(checkMillingAssignment({ ...dm, status: 'internal_qc' }, 'qc', '')).toBeNull()
    expect(checkMillingAssignment({ ...dm, status: 'internal_qc', qcComplete: false }, 'admin', '')).toMatch(/checklist/)
    expect(checkMillingAssignment({ serviceType: 'milling_only', status: 'scan_verified', qcComplete: false }, 'qc', '')).toBeNull()
    expect(checkMillingAssignment({ serviceType: 'milling_only', status: 'scan_received', qcComplete: false }, 'qc', '')).toMatch(/Validate/)
    expect(checkMillingAssignment({ ...dm, status: 'milling_in_progress' }, 'qc', 'broken')).toMatch(/Only an admin/)
    expect(checkMillingAssignment({ ...dm, status: 'milling_in_progress' }, 'admin', ' ')).toMatch(/reason/)
    expect(checkMillingAssignment({ ...dm, status: 'milling_in_progress' }, 'admin', 'broken')).toBeNull()
    expect(checkMillingAssignment({ ...dm, status: 'dispatched' }, 'admin', 'broken')).not.toBeNull()
  })
})

describe('capacity and dates', () => {
  it('counts a full centre, no limit and a limit of zero', () => {
    expect(capacityOf(4, 3)).toEqual({ limit: 4, used: 3, remaining: 1, percent: 75, full: false })
    expect(capacityOf(4, 5)).toMatchObject({ remaining: 0, full: true })
    expect(capacityOf(0, 0)).toMatchObject({ percent: 100, full: true })
    expect(capacityOf(null, 9).full).toBe(false)
    expect(monthStart(new Date('2026-12-25T10:00:00Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })

  it('skips weekends', () => {
    // 2026-12-25 is a Friday
    expect(addWorkingDays(new Date('2026-12-25T10:00:00Z'), 1).toISOString()).toBe('2026-12-28T10:00:00.000Z')
    expect(expectedDate('milling_only', new Date('2026-12-25T10:00:00Z'))!.toISOString()).toBe('2027-01-01T10:00:00.000Z')
    expect(expectedDate('design_only')).toBeNull()
  })
})

describe('what a centre charges', () => {
  const rate = (serviceType: string, category: string, subCategory: string, partnerRate: string, unitType = 'per_tooth'): CentreRate =>
    ({ serviceType, category, subCategory, partnerRate, unitType })

  it('prices each tooth of a crown', () => {
    const products = caseProducts('Crown & Bridge', { caseType: 'Crown', teeth: [11, 12] })
    expect(products[0]).toMatchObject({ category: 'Crown & Bridge', subCategory: 'Crown', teeth: 2 })
    const rates = [rate('milling_only', 'Crown & Bridge', 'Crown', '12.50')]
    expect(costOf(products, rates, 'milling_only')).toBe(25)
    expect(costOf(products, rates, 'design_only')).toBeNull()
  })

  it('needs both the implant and its crown, but not the add-ons', () => {
    const products = caseProducts('Implants', { caseType1: 'Custom', caseType2: 'Crown', teeth: [11], crownBridgeTeeth: [11, 12], modelRequired: 'yes' })
    expect(products.map((p) => [p.category, p.subCategory, p.optional ?? false])).toEqual([
      ['Implants', 'Custom', false], ['Crown & Bridge', 'Crown', false], ['Model', '3D Model', true],
    ])
    const implant = rate('design_only', 'Implants', 'Custom', '30')
    expect(costOf(products, [implant], 'design_only')).toBeNull()
    expect(costOf(products, [implant, rate('design_only', 'Crown & Bridge', 'Crown', '10')], 'design_only')).toBe(50)
  })

  it('never offers a centre for a product it cannot recognise', () => {
    expect(costOf(caseProducts('Something else', {}), [], 'design_only')).toBeNull()
  })

  it('uses the combined rate only when one centre does both parts', () => {
    expect(rateOrder('design_milling', 'milling', true)[0]).toBe('design_milling')
    expect(rateOrder('design_milling', 'milling')[0]).toBe('milling_only')
    expect(rateOrder('milling_only', 'milling')).toEqual(['milling_only'])
  })
})

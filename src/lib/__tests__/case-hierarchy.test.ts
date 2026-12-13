import { describe, expect, it } from 'vitest'
import { formatModelSummary, getModelDetailRows, isModelCategory } from '../case-hierarchy'

const rows = (d: Record<string, unknown> | null) =>
  Object.fromEntries(getModelDetailRows(d).map((r) => [r.label, r.value]))
const base = { caseType1: 'Quad Model', caseType2: 'Hollow', teeth: [], toothSystem: 'USA', modelRequired: null, notes: '' }

describe('3D Model case details', () => {
  it('labels every answer, in form order', () => {
    const data = { ...base, articulator: 'No', drainHoles: 'Yes', die: 'Yes', teeth: [3, 4] }
    expect(getModelDetailRows(data)).toEqual([
      { label: 'Case Type', value: 'Quad Model' },
      { label: 'Model Type', value: 'Hollow' },
      { label: 'Articulator', value: 'No' },
      { label: 'Drain Holes', value: 'Yes' },
      { label: 'Die (per tooth)', value: 'Yes' },
      { label: 'Die Teeth', value: '#3, #4 (Universal)' },
    ])
    expect(formatModelSummary(data)).toBe('Quad Model - Hollow (+Drain Holes, Die)')
  })

  it('tells articulator-only and drain-holes-only cases apart', () => {
    const articulator = { ...base, articulator: 'Yes' }
    const drainHoles = { ...base, drainHoles: 'Yes' }
    expect(rows(articulator)).toMatchObject({ Articulator: 'Yes', 'Drain Holes': 'Not specified' })
    expect(rows(drainHoles)).toMatchObject({ Articulator: 'Not specified', 'Drain Holes': 'Yes' })
    expect(formatModelSummary(articulator)).toBe('Quad Model - Hollow (+Articulator)')
    expect(formatModelSummary(drainHoles)).toBe('Quad Model - Hollow (+Drain Holes)')
  })

  it('ignores teeth left over from another category when Die is off', () => {
    expect(rows({ ...base, teeth: [8, 9] })).not.toHaveProperty('Die Teeth')
    expect(rows({ ...base, teeth: [8, 9] })['Die (per tooth)']).toBe('No')
  })

  it('shows the FDI numbering system', () => {
    expect(rows({ ...base, die: 'Yes', teeth: [11], toothSystem: 'FDI' })['Die Teeth']).toBe('#11 (FDI)')
  })

  it('handles missing data', () => {
    expect(rows(null)).toEqual({
      'Case Type': '—', 'Model Type': 'Not specified', Articulator: 'Not specified',
      'Drain Holes': 'Not specified', 'Die (per tooth)': 'No',
    })
    expect(formatModelSummary(null)).toBe('—')
  })

  it('matches only the 3D Model category', () => {
    expect(isModelCategory('3D Model')).toBe(true)
    expect(isModelCategory('Implants')).toBe(false)
    expect(isModelCategory(null)).toBe(false)
  })
})

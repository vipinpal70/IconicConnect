import { describe, it, expect } from 'vitest'
import { canOpenCase, parseSaveBody } from '@/src/lib/annotations'

const LAB = '11111111-1111-1111-1111-111111111111'
const OTHER_LAB = '22222222-2222-2222-2222-222222222222'
const person = (role: string, userType: string, id = LAB, createdBy: string | null = null) =>
  ({ id, role, userType, createdBy }) as Parameters<typeof canOpenCase>[0]

describe('canOpenCase (3D annotations)', () => {
  it('lets every staff role open any case', () => {
    for (const role of ['admin', 'qc', 'account_manager', 'designer', 'consultant']) {
      expect(canOpenCase(person(role, 'admin_portal', 'staff-id'), OTHER_LAB)).toBe(true)
    }
  })

  it('lets a lab open only its own cases', () => {
    expect(canOpenCase(person('client', 'lab_portal'), LAB)).toBe(true)
    expect(canOpenCase(person('client', 'lab_portal'), OTHER_LAB)).toBe(false)
  })

  it("gives a sub-user its parent lab's cases, not others", () => {
    const sub = person('subuser', 'lab_portal', 'sub-id', LAB)
    expect(canOpenCase(sub, LAB)).toBe(true)
    expect(canOpenCase(sub, OTHER_LAB)).toBe(false)
    expect(canOpenCase(sub, 'sub-id')).toBe(false)
  })

  it('refuses milling accounts', () => {
    for (const role of ['milling_admin', 'milling_production', 'milling_support']) {
      expect(canOpenCase(person(role, 'milling_portal'), LAB)).toBe(false)
    }
  })
})

describe('parseSaveBody', () => {
  it('fills defaults for a first save', () => {
    expect(parseSaveBody({})).toEqual({ schemaVersion: 1, expectedRevision: 0, layers: [] })
  })

  it('refuses bad input', () => {
    for (const body of [null, 'x', { layers: {} }, { expectedRevision: -1 }, { expectedRevision: '2' }, { schemaVersion: 0 }]) {
      const out = parseSaveBody(body)
      expect('response' in out && out.response.status).toBe(400)
    }
  })

  it('refuses a payload over 10 MB with 413', () => {
    const big = [{ id: 'l', annotations: [{ text: 'x'.repeat(10 * 1024 * 1024) }] }]
    const out = parseSaveBody({ layers: big })
    expect('response' in out && out.response.status).toBe(413)
  })
})

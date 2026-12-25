import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  caseStatus: 'ready_for_milling',
  acceptedAt: new Date() as Date | null,
  lock: vi.fn(),
  writes: [] as Record<string, unknown>[],
  log: vi.fn(async () => undefined),
  invalidate: vi.fn(async () => undefined),
}))

vi.mock('@/src/db', () => {
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ for: async (mode: string) => { h.lock(mode); return [{ status: h.caseStatus, millingStatus: 'ready_for_milling', productionCenterId: 'centre', productionAcceptedAt: h.acceptedAt }] } }) }) }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        h.writes.push(values)
        return { where: () => ({ returning: async () => [{ clientId: 'lab', ...values }] }) }
      },
    }),
  }
  return {
    db: {
      select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: 'assignment', millingStatus: 'ready_for_milling' }] }) }) }),
      transaction: (run: (t: typeof tx) => unknown) => run(tx),
    },
  }
})
vi.mock('@/src/lib/milling/portal-guard', () => ({ requireMillingUser: async () => ({ profile: { id: 'user' }, millingCenterId: 'centre' }) }))
vi.mock('@/src/lib/activity-log', () => ({ logActivity: h.log }))
vi.mock('@/src/lib/notifications/notification-dispatcher', () => ({ notifyCaseStatusChanged: vi.fn(async () => undefined) }))
vi.mock('@/src/lib/redis-cache', () => ({ invalidateCasesCache: h.invalidate }))

import { PATCH } from '@/src/app/api/milling/cases/[id]/status/route'

const patch = (status: string) => PATCH(
  new NextRequest('http://localhost/api', { method: 'PATCH', body: JSON.stringify({ status }) }),
  { params: Promise.resolve({ id: 'case' }) },
)

describe('milling status update', () => {
  beforeEach(() => {
    h.writes = []
    h.acceptedAt = new Date()
    vi.clearAllMocks()
  })

  it.each([['on_hold', 'On Hold'], ['cancelled', 'cancelled']])('refuses a case that is %s and changes nothing', async (status, text) => {
    h.caseStatus = status
    const res = await patch('milling_in_progress')
    expect(res.status).toBe(409)
    expect((await res.json()).error).toContain(text)
    expect(h.lock).toHaveBeenCalledWith('update')
    expect(h.writes).toEqual([])
    expect(h.log).not.toHaveBeenCalled()
    expect(h.invalidate).not.toHaveBeenCalled()
  })

  it('refuses a job the centre has not accepted, and a skipped step', async () => {
    h.caseStatus = 'ready_for_milling'
    expect((await patch('delivered')).status).toBe(409)
    h.acceptedAt = null
    expect((await patch('milling_in_progress')).status).toBe(409)
    expect(h.writes).toEqual([])
  })

  it('still updates the case and the assignment in production', async () => {
    h.caseStatus = 'ready_for_milling'
    const res = await patch('milling_in_progress')
    expect(res.status).toBe(200)
    expect(h.writes).toEqual([
      expect.objectContaining({ millingStatus: 'milling_in_progress' }),
      expect.objectContaining({ status: 'milling_in_progress' }),
    ])
    expect(h.log).toHaveBeenCalledTimes(1)
    expect(h.invalidate).toHaveBeenCalledWith('lab', 'case')
  })
})

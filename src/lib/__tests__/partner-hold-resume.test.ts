import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

type Row = Record<string, unknown>
const h = vi.hoisted(() => ({
  rows: {} as Record<string, Record<string, unknown>[]>,
  updates: [] as { table: string; values: Record<string, unknown> }[],
  notifyCentre: vi.fn(async () => undefined),
}))

vi.mock('@/src/db', () => {
  const query = (rows: Row[]) => {
    const q = Object.assign(Promise.resolve(rows), { where: () => q, limit: () => q, for: () => q, returning: () => q })
    return q
  }
  const db = {
    select: () => ({ from: (t: Table) => query(h.rows[getTableName(t)] ?? []) }),
    insert: () => ({ values: () => query([]) }),
    update: (t: Table) => ({
      set: (values: Row) => {
        h.updates.push({ table: getTableName(t), values })
        return query([{ ...h.rows[getTableName(t)]?.[0], ...values }])
      },
    }),
    transaction: (run: (tx: unknown) => unknown) => run(db),
  }
  return { db }
})
vi.mock('@/src/lib/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'admin' } } }) } }) }))
vi.mock('@/src/lib/activity-log', () => ({ logActivity: vi.fn(async () => undefined) }))
vi.mock('@/src/lib/notifications/notification-service', () => ({ NotificationService: { dispatch: vi.fn(async () => undefined) } }))
vi.mock('@/src/lib/notifications/notification-dispatcher', () => ({ notifyCaseStatusChanged: vi.fn(async () => undefined), notifyCentre: h.notifyCentre, notifyIconicTeam: vi.fn(async () => undefined) }))
vi.mock('@/src/lib/redis-cache', () => ({ invalidateCasesCache: vi.fn(async () => undefined), deleteCachedData: vi.fn(async () => undefined), getCachedData: vi.fn(), setCachedData: vi.fn() }))
vi.mock('@/src/lib/queue/case-cleanup', () => ({ caseObjectKeys: vi.fn(), enqueueCaseCleanup: vi.fn() }))
vi.mock('@/src/lib/queue/chat-jobs', () => ({ announceChatMessage: vi.fn() }))
vi.mock('@/src/lib/chat', () => ({ markCaseChatRead: vi.fn() }))

import { assignDesignCentre } from '@/src/lib/milling/assignment'
import { PUT } from '@/src/app/api/cases/[id]/route'

const day = (n: number) => new Date(Date.UTC(2026, 0, n))
const caseUpdate = () => h.updates.find((u) => u.table === 'cases')?.values
const resume = () => PUT(
  new NextRequest('http://localhost/api', { method: 'PUT', body: JSON.stringify({ status: 'scan_received' }) }),
  { params: Promise.resolve({ id: 'case' }) },
)

describe('design partner cases on hold', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.updates = []
    h.rows = {
      profiles: [{ id: 'admin', role: 'admin', userType: 'admin_portal' }],
      cases: [{ id: 'case', caseNumber: 'CAB-1', clientId: 'lab', status: 'on_hold', designSource: 'partner', serviceType: 'design_milling' }],
      milling_case_assignments: [{ designCenterId: 'centre', designAssignedAt: day(1), productionAssignedAt: null }],
    }
  })

  it('assigning a partner keeps the hold', async () => {
    await assignDesignCentre({ caseId: 'case', centerId: 'centre', qcId: 'qc', autoAdvanceToMilling: false, actorId: 'admin' })
    expect(caseUpdate()).toMatchObject({ designSource: 'partner', qcId: 'qc' })
    expect(new PgDialect().sqlToQuery(caseUpdate()!.status as SQL).sql)
      .toBe(`case when "cases"."status" = 'on_hold' then "cases"."status" else 'allocated_to_designer'::case_status end`)
  })

  it('resuming hands the case back to the partner and tells them', async () => {
    expect((await resume()).status).toBe(200)
    expect(caseUpdate()).toMatchObject({ status: 'allocated_to_designer' })
    expect(h.notifyCentre.mock.calls).toEqual([['centre', 'case', 'resumed', 'admin']])
  })

  it('resuming an internally designed case still goes to Scan Received', async () => {
    h.rows.cases[0].designSource = 'internal'
    h.rows.milling_case_assignments = []
    expect((await resume()).status).toBe(200)
    expect(caseUpdate()).toMatchObject({ status: 'scan_received' })
    expect(h.notifyCentre).not.toHaveBeenCalled()
  })

  it('does not send a case back to design once it was handed to production, unless it was reassigned since', async () => {
    h.rows.milling_case_assignments[0].productionAssignedAt = day(2)
    await resume()
    expect(caseUpdate()).toMatchObject({ status: 'scan_received' })

    h.updates = []
    h.rows.milling_case_assignments[0].designAssignedAt = day(3)
    await resume()
    expect(caseUpdate()).toMatchObject({ status: 'allocated_to_designer' })
  })
})

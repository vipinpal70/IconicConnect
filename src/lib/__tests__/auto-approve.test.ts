import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'

// No real database: the job would approve real cases and email their labs.
const h = vi.hoisted(() => ({
  selects: [] as unknown[][],
  updated: [] as unknown[][],
  updateWheres: [] as unknown[],
  dispatch: vi.fn(async () => undefined),
  invalidate: vi.fn(async () => undefined),
}))

vi.mock('../../db', () => ({
  db: {
    select: () => {
      const rows = h.selects.shift() ?? []
      return { from: () => ({ where: () => Object.assign(Promise.resolve(rows), { limit: async () => rows }) }) }
    },
    update: () => ({
      set: () => ({
        where: (w: unknown) => {
          h.updateWheres.push(w)
          return { returning: async () => h.updated.shift() ?? [] }
        },
      }),
    }),
  },
}))
vi.mock('../notifications/notification-service', () => ({ NotificationService: { dispatch: h.dispatch } }))
vi.mock('../redis-cache', () => ({ invalidateCasesCache: h.invalidate }))

import { runAutoApprove } from '../queue/auto-approve-task'

const DAY = 24 * 60 * 60 * 1000
const aCase = (id: string) => ({
  id, caseNumber: `CAB-${id}`, clientId: 'lab', designerId: null, qcId: null,
  status: 'submitted_to_client', submittedToClientAt: new Date(Date.now() - 8 * DAY), startTime: null,
})

describe('auto-approve', () => {
  beforeEach(() => {
    h.selects = []
    h.updated = []
    h.updateWheres = []
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('rechecks the status and the 7-day window in the write itself', async () => {
    h.selects = [[], [aCase('1')], []]
    h.updated = [[{ id: '1' }]]
    await runAutoApprove()

    const { sql, params } = new PgDialect().sqlToQuery(h.updateWheres[0] as SQL)
    expect(sql).toContain('"cases"."id" = $1')
    expect(sql).toContain('"cases"."status" = $2')
    expect(sql).toContain('"cases"."submitted_to_client_at" <= $3')
    expect(params.slice(0, 2)).toEqual(['1', 'submitted_to_client'])
    const ageDays = (Date.now() - new Date(params[2] as string).getTime()) / DAY
    expect(ageDays).toBeGreaterThan(6.9)
    expect(ageDays).toBeLessThan(7.1)
  })

  it('leaves a case alone when it was held or cancelled meanwhile, and carries on with the next one', async () => {
    h.selects = [[], [aCase('held'), aCase('ok')], []]
    h.updated = [[], [{ id: 'ok' }]] // the first write matches no row
    await runAutoApprove()

    expect(h.updateWheres).toHaveLength(2)
    expect(h.invalidate.mock.calls).toEqual([['lab', 'ok']])
    expect(h.dispatch).toHaveBeenCalledTimes(1)
    expect(h.dispatch).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'ok' }))
  })
})

import { describe, expect, it } from 'vitest'
import { caseStatusEnum } from '@/src/db/schema/case'
import { STATUS_MAPPING } from '@/src/lib/case-status-mapping'
import {
  DESIGNER_WORKLOAD_STATUSES,
  FINISHED_STATUSES,
  LAB_IN_PROGRESS_GROUP_KEYS,
  LAB_STATUS_FILTERS,
  OPEN_GROUP_KEYS,
  OPEN_STATUSES,
  STAFF_STATUS_FILTERS,
  STATUS_GROUPS,
  caseListHref,
  groupOfStatus,
  readCaseListLink,
  rowMatchesSince,
  statusesOf,
} from '@/src/lib/case-status-groups'

const ALL_STATUSES = caseStatusEnum.enumValues

describe('status groups', () => {
  it('put every case status in exactly one group', () => {
    const grouped = STATUS_GROUPS.flatMap((g) => g.statuses)
    expect([...grouped].sort()).toEqual([...ALL_STATUSES].sort())
    expect(new Set(grouped).size).toBe(grouped.length)
    for (const s of ALL_STATUSES) expect(groupOfStatus(s)).not.toBeNull()
  })

  it('split into open groups ("Right now") and finished groups (per period)', () => {
    const open = STATUS_GROUPS.filter((g) => g.kind === 'now').map((g) => g.key)
    expect(open).toEqual([...OPEN_GROUP_KEYS])
    for (const g of STATUS_GROUPS.filter((x) => x.kind === 'period')) expect(g.periodDate).toBeDefined()
    // Every finished status is terminal in the lifecycle map; every open one is not.
    for (const s of ALL_STATUSES) {
      const terminal = Boolean(STATUS_MAPPING.statuses[s]?.terminal)
      expect(OPEN_STATUSES.includes(s)).toBe(!terminal)
    }
    // FINISHED_STATUSES is exactly the rest, so "not finished" and "open" select the same cases.
    expect([...OPEN_STATUSES, ...FINISHED_STATUSES].sort()).toEqual([...ALL_STATUSES].sort())
  })

  it('keep Scan Rejected with validation and Change Requested with the rework (Q2, Q3)', () => {
    expect(groupOfStatus('scan_not_verified')).toBe('validation')
    expect(groupOfStatus('change_requested')).toBe('changes')
    expect(groupOfStatus('client_feedback')).toBe('changes')
    expect(groupOfStatus('on_hold')).toBe('hold')
  })

  it("count the lab's In Progress card over the open groups that are with Iconic", () => {
    const labNow = [...statusesOf(...LAB_IN_PROGRESS_GROUP_KEYS), ...statusesOf('client_review', 'hold')]
    expect([...labNow].sort()).toEqual([...OPEN_STATUSES].sort())
  })

  it('count Designer Workload over open statuses only', () => {
    for (const s of DESIGNER_WORKLOAD_STATUSES) expect(OPEN_STATUSES).toContain(s)
  })
})

describe('case list status filters', () => {
  it('staff lists: one option per group, same statuses as the cards', () => {
    expect(STAFF_STATUS_FILTERS.map((o) => o.key)).toEqual(STATUS_GROUPS.map((g) => g.key))
    const all = STAFF_STATUS_FILTERS.flatMap((o) => o.statuses)
    expect(new Set(all).size).toBe(ALL_STATUSES.length)
    expect(all.length).toBe(ALL_STATUSES.length) // no status in two options
  })

  it('lab list: In Progress first, then every group once', () => {
    expect(LAB_STATUS_FILTERS[0].key).toBe('in_progress')
    const groupOptions = LAB_STATUS_FILTERS.slice(1).flatMap((o) => o.statuses)
    expect([...groupOptions].sort()).toEqual([...ALL_STATUSES].sort())
  })
})

describe('card links', () => {
  it('round-trip through the list URL', () => {
    const href = caseListHref('/cases', {
      status: 'delivered',
      since: { at: '2026-12-21T18:30:00.000Z', by: 'completed' },
      mine: true,
    })
    expect(href).toBe('/cases?status=delivered&since=2026-12-21T18%3A30%3A00.000Z&sinceBy=completed&assigned=mine')
    const back = readCaseListLink(new URL(href, 'http://x').searchParams)
    expect(back).toEqual({ status: 'delivered', since: { at: '2026-12-21T18:30:00.000Z', by: 'completed' }, mine: true })
  })

  it('drop malformed values', () => {
    const link = readCaseListLink(new URLSearchParams('since=yesterday&sinceBy=x&assigned=all'))
    expect(link).toEqual({})
    const noBy = readCaseListLink(new URLSearchParams('since=2026-12-21T18:30:00.000Z&sinceBy=drop_table'))
    expect(noBy.since).toEqual({ at: '2026-12-21T18:30:00.000Z', by: 'created' })
  })

  it('match rows on the chosen date', () => {
    const since = { at: '2026-12-21T18:30:00.000Z', by: 'completed' as const }
    expect(rowMatchesSince({ createdAt: '2026-12-01T00:00:00Z', deliveredTime: '2026-12-22T01:00:00Z' }, since)).toBe(true)
    expect(rowMatchesSince({ createdAt: '2026-12-22T01:00:00Z', deliveredTime: '2026-12-20T01:00:00Z' }, since)).toBe(false)
    expect(rowMatchesSince({ createdAt: '2026-12-22T01:00:00Z', deliveredTime: null }, since)).toBe(false)
    expect(rowMatchesSince({ createdAt: '2026-12-01T00:00:00Z' }, null)).toBe(true)
  })
})

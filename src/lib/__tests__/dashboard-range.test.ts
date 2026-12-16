import { describe, expect, it } from 'vitest'
import {
  getDashboardPeriod,
  parseDashboardRange,
  periodCacheSuffix,
  volumeSeries,
  FALLBACK_TIME_ZONE,
} from '@/src/lib/dashboard-range'

const sp = (q: string) => new URLSearchParams(q)

describe('getDashboardPeriod', () => {
  // 2026-12-16 10:00 IST = 04:30 UTC
  const now = new Date('2026-12-16T04:30:00Z')

  it('today starts at local midnight (IST)', () => {
    const p = getDashboardPeriod('today', 'Asia/Kolkata', now)
    expect(p.from.toISOString()).toBe('2026-12-15T18:30:00.000Z')
    expect(p.bucket).toBe('hour')
  })

  it('rolling ranges include today', () => {
    expect(getDashboardPeriod('7d', 'Asia/Kolkata', now).from.toISOString()).toBe('2026-12-09T18:30:00.000Z')
    expect(getDashboardPeriod('15d', 'Asia/Kolkata', now).from.toISOString()).toBe('2026-12-01T18:30:00.000Z')
    expect(getDashboardPeriod('30d', 'Asia/Kolkata', now).from.toISOString()).toBe('2026-11-16T18:30:00.000Z')
    expect(getDashboardPeriod('90d', 'Asia/Kolkata', now).from.toISOString()).toBe('2026-09-17T18:30:00.000Z')
  })

  it('buckets per range', () => {
    expect(getDashboardPeriod('7d', 'UTC', now).bucket).toBe('day')
    expect(getDashboardPeriod('30d', 'UTC', now).bucket).toBe('day')
    expect(getDashboardPeriod('90d', 'UTC', now).bucket).toBe('week')
  })

  it('uses the local calendar day, not the UTC one', () => {
    // 04:30 UTC on the 16th is still the 15th in New York (UTC-5 in December)
    const p = getDashboardPeriod('today', 'America/New_York', now)
    expect(p.from.toISOString()).toBe('2026-12-15T05:00:00.000Z')
    expect(getDashboardPeriod('today', 'UTC', now).from.toISOString()).toBe('2026-12-16T00:00:00.000Z')
  })

  it('handles a DST change inside the period', () => {
    // US clocks went forward on 2026-03-08; 7 days back from 2026-03-10 crosses it
    const p = getDashboardPeriod('7d', 'America/New_York', new Date('2026-03-10T15:00:00Z'))
    expect(p.from.toISOString()).toBe('2026-03-04T05:00:00.000Z') // EST midnight
    const t = getDashboardPeriod('today', 'America/New_York', new Date('2026-03-10T15:00:00Z'))
    expect(t.from.toISOString()).toBe('2026-03-10T04:00:00.000Z') // EDT midnight
  })
})

describe('parseDashboardRange', () => {
  const now = new Date('2026-12-16T04:30:00Z')

  it('defaults to today', () => {
    expect(parseDashboardRange(sp(''), now)?.range).toBe('today')
    expect(parseDashboardRange(sp('range='), now)?.range).toBe('today')
  })

  it('rejects unknown ranges', () => {
    expect(parseDashboardRange(sp('range=bogus'), now)).toBeNull()
    expect(parseDashboardRange(sp('range=1d'), now)).toBeNull()
  })

  it('falls back on a missing or invalid time zone', () => {
    expect(parseDashboardRange(sp('range=7d'), now)?.tz).toBe(FALLBACK_TIME_ZONE)
    expect(parseDashboardRange(sp('range=7d&tz=Not/AZone'), now)?.tz).toBe(FALLBACK_TIME_ZONE)
    expect(parseDashboardRange(sp("range=7d&tz=UTC'; drop table cases;--"), now)?.tz).toBe(FALLBACK_TIME_ZONE)
    expect(parseDashboardRange(sp('range=7d&tz=Europe%2FLondon'), now)?.tz).toBe('Europe/London')
  })

  it('cache suffix changes at local midnight', () => {
    const before = parseDashboardRange(sp('range=today&tz=UTC'), new Date('2026-12-16T23:59:00Z'))!
    const after = parseDashboardRange(sp('range=today&tz=UTC'), new Date('2026-12-17T00:01:00Z'))!
    expect(periodCacheSuffix(before)).not.toBe(periodCacheSuffix(after))
  })
})

describe('volumeSeries', () => {
  const now = new Date('2026-12-16T04:30:00Z') // 10:00 IST

  it('today: one bar per hour up to now', () => {
    const p = getDashboardPeriod('today', 'Asia/Kolkata', now)
    const s = volumeSeries(p, [{ key: '2026-12-16 09', n: 3 }, { key: '2026-12-16 00', n: 1 }], now)
    expect(s).toHaveLength(11)
    expect(s[0]).toEqual({ label: '00:00', cases: 1 })
    expect(s[9]).toEqual({ label: '09:00', cases: 3 })
    expect(s[10]).toEqual({ label: '10:00', cases: 0 })
  })

  it('7 days: one bar per day, zero-filled, oldest first', () => {
    const p = getDashboardPeriod('7d', 'Asia/Kolkata', now)
    const s = volumeSeries(p, [{ key: '2026-12-10', n: 2 }, { key: '2026-12-16', n: 5 }], now)
    expect(s.map((x) => x.label)).toEqual(['10 Dec', '11 Dec', '12 Dec', '13 Dec', '14 Dec', '15 Dec', '16 Dec'])
    expect(s[0].cases).toBe(2)
    expect(s[6].cases).toBe(5)
    expect(s.reduce((a, x) => a + x.cases, 0)).toBe(7)
  })

  it('90 days: 13 weekly bars that add up to the total', () => {
    const p = getDashboardPeriod('90d', 'Asia/Kolkata', now)
    const s = volumeSeries(p, [{ key: '2026-09-18', n: 1 }, { key: '2026-09-17', n: 9 }, { key: '2026-10-01', n: 4 }, { key: '2026-12-16', n: 2 }], now)
    expect(s).toHaveLength(13)
    expect(s[0]).toEqual({ label: '18 Sep', cases: 1 }) // the 17th is before the period
    expect(s.reduce((a, x) => a + x.cases, 0)).toBe(7)
    expect(s[12].cases).toBe(2)
  })
})

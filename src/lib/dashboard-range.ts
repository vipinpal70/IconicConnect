/**
 * The period filter shared by every dashboard (admin, ops, client/sub-user).
 * Pure: no DB or server imports, so pages can use the labels too. See dashboard-changes-implement-plan.md.
 */

export const DASHBOARD_RANGES = ['today', '7d', '15d', '30d', '90d'] as const
export type DashboardRange = (typeof DASHBOARD_RANGES)[number]
export type DashboardBucket = 'hour' | 'day' | 'week'

export const DEFAULT_DASHBOARD_RANGE: DashboardRange = 'today'
export const FALLBACK_TIME_ZONE = 'Asia/Kolkata'

const RANGE_DAYS: Record<DashboardRange, number> = { today: 1, '7d': 7, '15d': 15, '30d': 30, '90d': 90 }

export const DASHBOARD_RANGE_LABELS: Record<DashboardRange, string> = {
  today: 'Today',
  '7d': 'Last Week',
  '15d': 'Last 15 Days',
  '30d': 'Last 30 Days',
  '90d': 'Last 90 Days',
}

/** For sentences: "Cases received today" / "… in the last 7 days". */
export const DASHBOARD_RANGE_PHRASES: Record<DashboardRange, string> = {
  today: 'today',
  '7d': 'in the last 7 days',
  '15d': 'in the last 15 days',
  '30d': 'in the last 30 days',
  '90d': 'in the last 90 days',
}

export function isDashboardRange(v: unknown): v is DashboardRange {
  return typeof v === 'string' && (DASHBOARD_RANGES as readonly string[]).includes(v)
}

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length === 0 || tz.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export interface DashboardPeriod {
  range: DashboardRange
  tz: string
  /** Local midnight in `tz` at the start of the period (today's midnight for 'today'). */
  from: Date
  bucket: DashboardBucket
}

// ---------- time-zone arithmetic (Intl only, no dependency) ----------

interface LocalParts { y: number; m: number; d: number; h: number }

const partsFormatters = new Map<string, Intl.DateTimeFormat>()
function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = partsFormatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    partsFormatters.set(tz, f)
  }
  return f
}

function localParts(date: Date, tz: string): LocalParts & { mi: number; s: number } {
  const p: Record<string, number> = {}
  for (const part of formatterFor(tz).formatToParts(date)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value)
  }
  return { y: p.year, m: p.month, d: p.day, h: p.hour % 24, mi: p.minute, s: p.second }
}

/** Milliseconds the zone is ahead of UTC at `date`. */
function zoneOffset(date: Date, tz: string): number {
  const p = localParts(date, tz)
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s)
  return asUtc - Math.floor(date.getTime() / 1000) * 1000
}

/** The instant of 00:00 on local calendar day y-m-d in `tz` (second pass handles a DST change that day). */
function localMidnight(y: number, m: number, d: number, tz: string): Date {
  const guess = Date.UTC(y, m - 1, d)
  const off1 = zoneOffset(new Date(guess), tz)
  let t = guess - off1
  const off2 = zoneOffset(new Date(t), tz)
  if (off2 !== off1) t = guess - off2
  return new Date(t)
}

/** y-m-d shifted by `days` calendar days. */
function addDays(y: number, m: number, d: number, days: number): { y: number; m: number; d: number } {
  const t = new Date(Date.UTC(y, m - 1, d + days))
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }
}

const pad = (n: number) => String(n).padStart(2, '0')
const dayKey = (x: { y: number; m: number; d: number }) => `${x.y}-${pad(x.m)}-${pad(x.d)}`
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dayLabel = (x: { m: number; d: number }) => `${x.d} ${MONTHS[x.m - 1]}`

// ---------- public API ----------

export function getDashboardPeriod(range: DashboardRange, tz: string, now: Date = new Date()): DashboardPeriod {
  const today = localParts(now, tz)
  const start = addDays(today.y, today.m, today.d, -(RANGE_DAYS[range] - 1))
  return {
    range,
    tz,
    from: localMidnight(start.y, start.m, start.d, tz),
    bucket: range === 'today' ? 'hour' : range === '90d' ? 'week' : 'day',
  }
}

/**
 * Reads ?range= and ?tz=. A missing range means 'today'; an unknown one returns null (the route answers 400).
 * A missing or invalid tz falls back to FALLBACK_TIME_ZONE.
 */
export function parseDashboardRange(sp: URLSearchParams, now: Date = new Date()): DashboardPeriod | null {
  const raw = sp.get('range')
  const range = raw === null || raw === '' ? DEFAULT_DASHBOARD_RANGE : raw
  if (!isDashboardRange(range)) return null
  const tzRaw = sp.get('tz')
  const tz = isValidTimeZone(tzRaw) ? tzRaw : FALLBACK_TIME_ZONE
  return getDashboardPeriod(range, tz, now)
}

/** Cache-key suffix: the range plus the instant it starts, so "today" stops matching at local midnight. */
export function periodCacheSuffix(p: DashboardPeriod): string {
  return `${p.range}:${p.from.toISOString()}`
}

/**
 * The SQL key format for grouping a timestamp by local time (Postgres to_char): hour for 'today', else day.
 * Weeks are built from days in volumeSeries().
 */
export function bucketSqlFormat(bucket: DashboardBucket): string {
  return bucket === 'hour' ? 'YYYY-MM-DD HH24' : 'YYYY-MM-DD'
}

/**
 * Turns grouped rows ({ key: to_char(local time, bucketSqlFormat), n }) into the chart series, with every
 * bucket of the period present (zeros included) and in order.
 */
export function volumeSeries(
  p: DashboardPeriod,
  rows: { key: string; n: number }[],
  now: Date = new Date(),
): { label: string; cases: number }[] {
  const counts = new Map<string, number>()
  for (const r of rows) counts.set(r.key, (counts.get(r.key) ?? 0) + Number(r.n))

  const today = localParts(now, p.tz)
  if (p.bucket === 'hour') {
    const day = dayKey(today)
    return Array.from({ length: today.h + 1 }, (_, h) => ({
      label: `${pad(h)}:00`,
      cases: counts.get(`${day} ${pad(h)}`) ?? 0,
    }))
  }

  const days = RANGE_DAYS[p.range]
  const first = addDays(today.y, today.m, today.d, -(days - 1))
  const perBucket = p.bucket === 'week' ? 7 : 1
  const out: { label: string; cases: number }[] = []
  for (let i = 0; i < days; i += perBucket) {
    const start = addDays(first.y, first.m, first.d, i)
    let cases = 0
    for (let j = i; j < Math.min(i + perBucket, days); j++) {
      cases += counts.get(dayKey(addDays(first.y, first.m, first.d, j))) ?? 0
    }
    out.push({ label: dayLabel(start), cases })
  }
  return out
}

/** The viewer's time zone, for the page to send as ?tz=. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || FALLBACK_TIME_ZONE
  } catch {
    return FALLBACK_TIME_ZONE
  }
}

/** Query string for a dashboard fetch. */
export function dashboardRangeQuery(range: DashboardRange): string {
  return `range=${encodeURIComponent(range)}&tz=${encodeURIComponent(browserTimeZone())}`
}

/** Kept apart from capacity.ts so pages can use it without the database. */

export type Capacity = { limit: number | null; used: number; remaining: number | null; percent: number | null; full: boolean }

export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

export function capacityOf(limit: number | null, used: number): Capacity {
  if (limit === null) return { limit, used, remaining: null, percent: null, full: false }
  return {
    limit,
    used,
    remaining: Math.max(limit - used, 0),
    percent: limit > 0 ? Math.round((used / limit) * 100) : 100,
    full: used >= limit,
  }
}

export function capacityText(c: Capacity): string {
  return c.limit === null ? `${c.used} this month, no limit set` : `${c.used} of ${c.limit} used (${c.percent}%), ${c.remaining} left`
}

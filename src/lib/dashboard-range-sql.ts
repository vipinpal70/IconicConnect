import { sql, type SQL, type AnyColumn } from 'drizzle-orm'
import { bucketSqlFormat, type DashboardPeriod } from '@/src/lib/dashboard-range'

/**
 * Local-time group key for a `timestamp without time zone` column, in the format volumeSeries() expects.
 * Phase 2 stores these columns as UTC wall-clock time (DB session time zone UTC), so the value is first
 * marked as UTC, then shifted to the viewer's zone. (On the live branch the columns are timestamptz and the
 * first step is not needed.)
 * `tz` was validated by parseDashboardRange and is sent as a bound parameter, never as SQL text.
 * Group by position (`sql\`1\``): Postgres sees the same expression with different parameter numbers otherwise.
 */
export function localBucketKey(col: AnyColumn | SQL, p: DashboardPeriod): SQL<string> {
  return sql<string>`to_char((${col} AT TIME ZONE 'UTC') AT TIME ZONE ${p.tz}::text, ${bucketSqlFormat(p.bucket)}::text)`
}

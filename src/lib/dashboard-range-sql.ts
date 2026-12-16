import { sql, type SQL, type AnyColumn } from 'drizzle-orm'
import { bucketSqlFormat, type DashboardPeriod } from '@/src/lib/dashboard-range'

/**
 * Local-time group key for a timestamptz column, in the format volumeSeries() expects.
 * `tz` was validated by parseDashboardRange and is sent as a bound parameter, never as SQL text.
 * Group by position (`sql\`1\``): Postgres sees the same expression with different parameter numbers otherwise.
 */
export function localBucketKey(col: AnyColumn | SQL, p: DashboardPeriod): SQL<string> {
  return sql<string>`to_char(${col} AT TIME ZONE ${p.tz}::text, ${bucketSqlFormat(p.bucket)}::text)`
}

import 'dotenv/config'
import { db } from '../src/db'
import { cases } from '../src/db/schema/case'
import { activityLogs } from '../src/db/schema/activity-log'
import { and, eq, isNull, lte, or } from 'drizzle-orm'

/**
 * One-off backfill for cases stuck at status='submitted_to_client' whose
 * `submittedToClientAt` was never stamped (see approval-checklist/route.ts fix).
 * Determines the real "submitted to client" date from the case's timeline
 * instead, and auto-approves anything past the 7-day window.
 *
 * Usage:
 *   npx tsx scripts/backfill-auto-approve-stale-cases.ts            (dry run — no writes)
 *   npx tsx scripts/backfill-auto-approve-stale-cases.ts --apply    (writes changes)
 */

const AUTO_APPROVE_DAYS = 7

function resolveSubmittedDate(c: typeof cases.$inferSelect): { date: Date; source: 'submittedToClientAt' | 'updatedAt' } {
  // submitted_to_client_at is stamped on every transition into client review; fall back to the last update.
  if (c.submittedToClientAt) return { date: c.submittedToClientAt, source: 'submittedToClientAt' }
  return { date: c.updatedAt, source: 'updatedAt' }
}

async function main() {
  const apply = process.argv.includes('--apply')
  console.log(`\n=== Backfill: auto-approve stale 'submitted_to_client' cases (${apply ? 'APPLY' : 'DRY RUN'}) ===\n`)

  const threshold = new Date()
  threshold.setDate(threshold.getDate() - AUTO_APPROVE_DAYS)

  const pending = await db.select().from(cases).where(eq(cases.status, 'submitted_to_client'))
  console.log(`Found ${pending.length} case(s) with status='submitted_to_client'.\n`)

  let approvedCount = 0
  let skippedRecent = 0
  let skippedChanged = 0
  let failedCount = 0

  for (const c of pending) {
    const label = c.caseNumber ?? c.id
    const { date, source } = resolveSubmittedDate(c)
    const daysSince = (Date.now() - date.getTime()) / (1000 * 60 * 60 * 24)

    if (date > threshold) {
      skippedRecent++
      console.log(`SKIP    ${label} — last submitted ${date.toISOString()} (${daysSince.toFixed(1)}d ago, source=${source}) — under ${AUTO_APPROVE_DAYS} days`)
      continue
    }

    console.log(`${apply ? 'APPROVE' : 'WOULD APPROVE'} ${label} — last submitted ${date.toISOString()} (${daysSince.toFixed(1)}d ago, source=${source})`)

    if (!apply) {
      approvedCount++
      continue
    }

    try {
      const deliveredTime = new Date()
      const tat = c.startTime
        ? Math.round((deliveredTime.getTime() - c.startTime.getTime()) / 60000)
        : null

      const approved = await db.transaction(async (tx) => {
        // Checked again in the write itself (same rule as resolveSubmittedDate): a case put on hold,
        // cancelled, rejected or resubmitted since the query above must keep its new status.
        const updated = await tx
          .update(cases)
          .set({
            status: 'approved',
            autoApproved: true,
            submittedToClientAt: c.submittedToClientAt ?? date,
            deliveredTime,
            tat,
          })
          .where(and(
            eq(cases.id, c.id),
            eq(cases.status, 'submitted_to_client'),
            or(
              lte(cases.submittedToClientAt, threshold),
              and(isNull(cases.submittedToClientAt), lte(cases.updatedAt, threshold)),
            ),
          ))
          .returning({ id: cases.id })
        if (updated.length === 0) return false

        await tx.insert(activityLogs).values({
          caseId: c.id,
          actorName: 'System',
          action: 'case.auto_approved',
          label: 'Auto-approved by system',
          clientVisible: true,
        })
        return true
      })

      if (!approved) {
        skippedChanged++
        console.log(`  -> skipped, it changed since the check.`)
        continue
      }

      approvedCount++
      console.log(`  -> approved.`)
    } catch (err) {
      failedCount++
      console.error(`  -> FAILED for ${c.id}:`, err)
    }
  }

  console.log(`\n=== Done. ${apply ? 'Approved' : 'Would approve'}: ${approvedCount}. Skipped (recent): ${skippedRecent}. Skipped (changed): ${skippedChanged}. Failed: ${failedCount}. ===\n`)
  if (!apply) {
    console.log(`This was a dry run — no changes were made. Re-run with --apply to write changes.\n`)
  }
  process.exit(0)
}

main().catch((err) => {
  console.error('Fatal error:', err)
  process.exit(1)
})

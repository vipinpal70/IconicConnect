import { eq, like, or, sql } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases, caseFiles, caseHoldFiles, casePreviewFiles, caseReferenceFiles } from '@/src/db/schema/case'
import { chatMessages } from '@/src/db/schema/chat'
import { notifications } from '@/src/db/schema/notification'
import { caseCleanupQueue, connection } from './client'
import { notificationsChanged } from '../notifications/changed'
import { deleteKeys, keyFromProxyUrl } from '../r2-objects'
import { keyRecords } from '../storage-access'

/**
 * Case deletion is split in two on purpose:
 *   1. the request deletes the case and its rows in one transaction and returns immediately;
 *   2. THIS job removes the things that are slow or can fail independently: R2 objects and stale notifications.
 * The user never waits on object storage, and an R2 outage can never make "delete case" fail or half-apply.
 */

export type CaseCleanupJob = {
  caseId: string
  caseNumber: string | null
  /** R2 keys of the deleted case's files (scans, previews, reference, hold, output, teeth library, chat). */
  keys: string[]
}

const KEYS_PER_JOB = 2000 // keeps Redis payloads small; ~2 DeleteObjects calls per job

/** Every R2 key a case's rows point at. Read before the case is deleted. */
export async function caseObjectKeys(caseId: string): Promise<string[]> {
  const [scan, preview, reference, hold, chat, own] = await Promise.all([
    db.select({ url: caseFiles.fileUrl }).from(caseFiles).where(eq(caseFiles.caseId, caseId)),
    db.select({ url: casePreviewFiles.fileUrl }).from(casePreviewFiles).where(eq(casePreviewFiles.caseId, caseId)),
    db.select({ url: caseReferenceFiles.fileUrl }).from(caseReferenceFiles).where(eq(caseReferenceFiles.caseId, caseId)),
    db.select({ url: caseHoldFiles.fileUrl }).from(caseHoldFiles).where(eq(caseHoldFiles.caseId, caseId)),
    db.select({ url: chatMessages.fileUrl }).from(chatMessages).where(eq(chatMessages.caseId, caseId)),
    db
      .select({ output: cases.outputFile, preview: cases.previewFile, teeth: cases.teethLibraryFileUrl })
      .from(cases)
      .where(eq(cases.id, caseId)),
  ])
  const urls = [
    ...[scan, preview, reference, hold, chat].flatMap((rows) => rows.map((r) => r.url)),
    ...own.flatMap((r) => [r.output, r.preview, r.teeth]),
  ]
  const keys = new Set<string>()
  for (const url of urls) {
    const key = keyFromProxyUrl(url) // null for legacy Supabase URLs, which are not in R2
    if (key) keys.add(key)
  }
  return [...keys]
}

/** Fire-and-forget. Never throws: if Redis is down the orphan sweep (r2-cleanup) still reclaims the objects. */
export async function enqueueCaseCleanup(job: CaseCleanupJob): Promise<void> {
  // The queue connection retries forever by design; never let a request-path caller wait on it.
  if (connection.status !== 'ready') {
    console.error('[case-cleanup] Redis not ready — skipping enqueue; the orphan sweep will reclaim the objects')
    return
  }
  try {
    const chunks: string[][] = []
    for (let i = 0; i < job.keys.length; i += KEYS_PER_JOB) chunks.push(job.keys.slice(i, i + KEYS_PER_JOB))
    if (chunks.length === 0) chunks.push([]) // still run the notification cleanup
    await caseCleanupQueue.addBulk(
      chunks.map((keys, i) => ({
        name: 'cleanup',
        data: { ...job, keys } satisfies CaseCleanupJob,
        opts: { jobId: `case-cleanup-${job.caseId}-${i}` }, // idempotent: a double-clicked delete queues once
      })),
    )
  } catch (err) {
    console.error('[case-cleanup] enqueue failed — objects will be reclaimed by the orphan sweep:', (err as Error).message)
  }
}

type Deps = {
  deleteKeys: (keys: string[]) => Promise<number>
  isKeyInUse: (key: string) => Promise<boolean>
}

const defaultDeps: Deps = {
  deleteKeys,
  isKeyInUse: async (key) => (await keyRecords(key)).length > 0,
}

export async function processCaseCleanup(
  data: CaseCleanupJob,
  deps: Deps = defaultDeps,
): Promise<{ notificationsRemoved: number; objectsRequested: number; objectsKept: number }> {
  // Stale notifications for the case (links / metadata). Off the request path because the LIKE scan is not indexed.
  const removed = await db
    .delete(notifications)
    .where(
      or(
        eq(notifications.link, `/cases/${data.caseId}`),
        eq(notifications.link, `/admin/cases/${data.caseId}`),
        like(notifications.link, `%/cases/${data.caseId}%`),
        sql`${notifications.metadata}->>'caseId' = ${data.caseId}`,
      ),
    )
    .returning({ userId: notifications.userId })
  await notificationsChanged(removed.map((n) => n.userId))

  // Older uploads share flat `<lab>/<name>` keys, so one object can back files of several cases. Never delete
  // an object that a surviving row still points at — re-checked HERE (not at enqueue time) so late re-uploads count.
  const toDelete: string[] = []
  for (const key of data.keys) {
    if (!(await deps.isKeyInUse(key))) toDelete.push(key)
  }
  if (toDelete.length > 0) {
    const deleted = await deps.deleteKeys(toDelete) // throws/returns short on failure -> BullMQ retries with backoff
    if (deleted < toDelete.length) throw new Error(`R2 deleted ${deleted}/${toDelete.length} objects; retrying`)
  }
  return { notificationsRemoved: removed.length, objectsRequested: toDelete.length, objectsKept: data.keys.length - toDelete.length }
}

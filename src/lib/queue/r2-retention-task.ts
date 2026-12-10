import 'dotenv/config';
import { isNotNull } from 'drizzle-orm';
import { db } from '../../db';
import { caseFiles, casePreviewFiles, caseReferenceFiles, caseHoldFiles, cases } from '../../db/schema/case';
import { chatMessages } from '../../db/schema/chat';
import { millingCenters } from '../../db/schema/milling';
import { preferenceForms } from '../../db/schema/preference-form';
import { supAttachments } from '../../db/schema/support';
import { annotationDocuments, annotationVersions } from '../../db/schema/annotation';
import { R2_BUCKET } from '../r2';
import { listAllR2Objects, deleteKeys, keyFromProxyUrl } from '../r2-objects';
import { isCaseFileKey } from '../security/storage-rules';
import { proxyUrlsIn } from './r2-cleanup-task';

/**
 * R2 age-based retention: deletes files stored for at least RETENTION_MONTHS (default 3), but ONLY these:
 *   - case files: everything related to a case. Any object a case record points at: scans and other case
 *     files (case_files), preview files, reference images, hold images, cases.output_file / preview_file /
 *     teeth_library_file_url, case chat documents (chat_messages.file_url), and any file link inside the
 *     case's JSON (cases.sub_type_data, cases.timeline) or its 3D annotations;
 *   - support chat files: objects in sup_attachments.r2_key (under `support/`).
 * Everything else is kept, whatever its age: milling centre contracts, preference-form images, database
 * backups (also hard-blocked in r2-objects.ts), staged bulk uploads, and any object no record explains
 * (those are the orphan sweep's job, r2-cleanup-task.ts). A key that is ALSO used by a preference form or a
 * milling contract is kept too.
 *
 * The records stay as they are: a case or conversation then shows its file as expired (support derives this
 * from the same R2_RETENTION_MONTHS). If the database cannot be read, nothing is deleted.
 * Runs quarterly via r2-retention-scheduler.ts. Age is each object's R2 LastModified.
 *
 * Run directly:   npx tsx src/lib/queue/r2-retention-task.ts
 *   --dry-run     list what would be deleted without deleting
 */

const RETENTION_MONTHS = Number(process.env.R2_RETENTION_MONTHS) || 3;

/** The oldest LastModified an object may have and still be kept. */
function retentionCutoff(now = new Date()): Date {
  const cutoff = new Date(now);
  cutoff.setMonth(cutoff.getMonth() - RETENTION_MONTHS);
  return cutoff;
}

export interface RetentionKeys {
  /** Keys of case files and support chat files: the only ones this job may delete. */
  eligible: Set<string>;
  /** Keys something else also relies on: never deleted here. */
  keep: Set<string>;
}

/** Reads which keys are case or support files, and which other records must keep. */
export async function loadRetentionKeys(): Promise<RetentionKeys> {
  const [scanRows, previewRows, referenceRows, holdRows, caseRows, chatRows, supportRows, contractRows, formRows, annotationRows, versionRows] = await Promise.all([
    db.select({ url: caseFiles.fileUrl }).from(caseFiles),
    db.select({ url: casePreviewFiles.fileUrl }).from(casePreviewFiles),
    db.select({ url: caseReferenceFiles.fileUrl }).from(caseReferenceFiles),
    db.select({ url: caseHoldFiles.fileUrl }).from(caseHoldFiles),
    db
      .select({ output: cases.outputFile, preview: cases.previewFile, teeth: cases.teethLibraryFileUrl, subTypeData: cases.subTypeData, timeline: cases.timeline })
      .from(cases),
    db.select({ url: chatMessages.fileUrl }).from(chatMessages).where(isNotNull(chatMessages.fileUrl)),
    db.select({ key: supAttachments.r2Key }).from(supAttachments),
    db.select({ key: millingCenters.contractDocKey }).from(millingCenters).where(isNotNull(millingCenters.contractDocKey)),
    db.select({ payload: preferenceForms.payload }).from(preferenceForms),
    db.select({ data: annotationDocuments.documentData }).from(annotationDocuments),
    db.select({ data: annotationVersions.documentData }).from(annotationVersions),
  ]);

  const eligible = new Set<string>();
  const caseUrl = (url: string | null | undefined) => {
    const key = keyFromProxyUrl(url);
    if (key && isCaseFileKey(key)) eligible.add(key);
  };
  for (const rows of [scanRows, previewRows, referenceRows, holdRows, chatRows]) rows.forEach((r) => caseUrl(r.url));
  caseRows.forEach((r) => {
    caseUrl(r.output);
    caseUrl(r.preview);
    caseUrl(r.teeth);
    proxyUrlsIn(r.subTypeData).forEach(caseUrl);
    proxyUrlsIn(r.timeline).forEach(caseUrl);
  });
  for (const rows of [annotationRows, versionRows]) rows.forEach((r) => proxyUrlsIn(r.data).forEach(caseUrl));
  supportRows.forEach((r) => {
    if (r.key.startsWith('support/')) eligible.add(r.key);
  });

  const keep = new Set<string>();
  contractRows.forEach((r) => {
    if (r.key) keep.add(r.key);
  });
  formRows.forEach((r) =>
    proxyUrlsIn(r.payload).forEach((url) => {
      const key = keyFromProxyUrl(url);
      if (key) keep.add(key);
    }),
  );
  return { eligible, keep };
}

/** Which objects to delete: old enough, a case or support file, and nothing else relies on them. */
export function selectExpired(
  objects: Array<{ key: string; lastModified?: Date }>,
  keys: RetentionKeys,
  cutoff: Date,
): { toDelete: string[]; recent: number; noDate: number; notCaseOrSupport: number; sharedKept: number } {
  const toDelete: string[] = [];
  let recent = 0;
  let noDate = 0;
  let notCaseOrSupport = 0;
  let sharedKept = 0;
  for (const obj of objects) {
    if (!keys.eligible.has(obj.key)) {
      notCaseOrSupport++;
      continue;
    }
    if (keys.keep.has(obj.key)) {
      sharedKept++;
      continue;
    }
    // Without a timestamp we can't prove the object is old enough: keep it
    if (!obj.lastModified) {
      noDate++;
      continue;
    }
    if (obj.lastModified.getTime() <= cutoff.getTime()) toDelete.push(obj.key);
    else recent++;
  }
  return { toDelete, recent, noDate, notCaseOrSupport, sharedKept };
}

export async function runR2Retention(options: { dryRun?: boolean } = {}): Promise<void> {
  const dryRun = options.dryRun ?? false;
  const cutoff = retentionCutoff();

  console.log(
    `[R2 Retention] Deleting case and support files stored on/before ${cutoff.toISOString()} ` +
      `(>= ${RETENTION_MONTHS} months old) from bucket "${R2_BUCKET}"${dryRun ? ' (DRY RUN)' : ''}.`
  );

  // Read the database first: if it fails, the run stops here and nothing is deleted
  const keys = await loadRetentionKeys();
  console.log(`[R2 Retention] ${keys.eligible.size} case/support file(s) known to the database.`);

  const objects = await listAllR2Objects();
  console.log(`[R2 Retention] ${objects.length} objects found in the bucket.`);

  const { toDelete, recent, noDate, notCaseOrSupport, sharedKept } = selectExpired(objects, keys, cutoff);
  console.log(
    `[R2 Retention] ${toDelete.length} object(s) to delete. Kept: ${notCaseOrSupport} not case/support files, ` +
      `${recent} newer than cutoff${noDate ? `, ${noDate} with no timestamp` : ''}${sharedKept ? `, ${sharedKept} also used elsewhere` : ''}.`
  );

  if (toDelete.length === 0) {
    console.log('[R2 Retention] Nothing to delete. Done.');
    return;
  }

  if (dryRun) {
    for (const key of toDelete) console.log(`[R2 Retention] [dry-run] would delete: ${key}`);
    console.log(`[R2 Retention] DRY RUN complete — ${toDelete.length} object(s) would be deleted.`);
    return;
  }

  const deleted = await deleteKeys(toDelete);
  console.log(`[R2 Retention] Complete — deleted ${deleted}/${toDelete.length} object(s).`);
}

// Support running directly: npx tsx src/lib/queue/r2-retention-task.ts [--dry-run]
if (require.main === module) {
  const args = new Set(process.argv.slice(2));
  runR2Retention({ dryRun: args.has('--dry-run') })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[R2 Retention] Fatal error:', err);
      process.exit(1);
    });
}

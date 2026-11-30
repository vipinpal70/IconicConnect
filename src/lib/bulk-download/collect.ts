import { isOurSupabaseStorageUrl } from '@/src/lib/security/safe-url'
import { and, asc, eq, inArray, isNull, notInArray } from 'drizzle-orm'
import { db } from '@/src/db'
import { caseDetails } from '@/src/db/schema/case'
import { files } from '@/src/db/schema/files'
import { listByCases, pickPerCase, toProxyUrl } from '@/src/lib/files-repo'
import { profiles } from '@/src/db/schema/profile'
import { keyFromProxyUrl } from '@/src/lib/r2-objects'
import { isCaseFileKey } from '@/src/lib/security/storage-rules'
import { fileNameFromUrl, sanitizeSegment } from './names'
import type { CaseRow } from './access'
import type { InternalInclude, SkippedItem, SourceRef, ZipEntryPlan } from './types'

// Uploaders whose case_files are NOT "client/lab" files: design-side notes/attachments.
// Admin is kept — admins create cases on behalf of clients.
const NON_LAB_UPLOADER_ROLES = [
  'designer', 'qc',
] as const

/** Stored URL → source. Proxy URL → R2 key; absolute URL (legacy Supabase) → http; else null. */
export function resolveSource(url: string | null | undefined): SourceRef | null {
  if (!url) return null
  const key = keyFromProxyUrl(url)
  if (key) return isCaseFileKey(key) ? { kind: 'r2', key } : null
  // Legacy uploads only: our own Supabase Storage host. Any other absolute URL is refused — the value is
  // client-controllable, so fetching it server-side would be an SSRF.
  if (isOurSupabaseStorageUrl(url)) return { kind: 'http', url }
  return null
}

type Collector = {
  entries: ZipEntryPlan[]
  skipped: SkippedItem[]
  add: (c: CaseRow, folder: string, fileName: string, url: string | null | undefined, size: number | null) => void
}

function makeCollector(): Collector {
  const entries: ZipEntryPlan[] = []
  const skipped: SkippedItem[] = []
  return {
    entries,
    skipped,
    add(c, folder, fileName, url, size) {
      const source = resolveSource(url)
      if (!source) {
        skipped.push({ caseId: c.id, caseNumber: c.caseNumber, reason: `${fileName}: unsupported or missing file location` })
        return
      }
      entries.push({
        caseId: c.id,
        caseNumber: c.caseNumber ?? c.id,
        path: `${folder}${sanitizeSegment(fileName)}`,
        source,
        size,
      })
    },
  }
}

async function addOutputs(col: Collector, rows: CaseRow[], outputFolder: string, previewFolder: string) {
  const ids = rows.map((r) => r.id)
  const [previews, outputs, notes] = await Promise.all([
    listByCases(ids, 'preview'),
    pickPerCase(ids, 'output', 'latest'),
    db.select({ caseId: caseDetails.caseId, outputNote: caseDetails.outputNote }).from(caseDetails).where(inArray(caseDetails.caseId, ids)),
  ])
  const noteByCase = new Map(notes.map((n) => [n.caseId, n.outputNote]))
  for (const c of rows) {
    const out = outputs.get(c.id)
    if (out) col.add(c, outputFolder, out.fileName || fileNameFromUrl(out.fileUrl), out.fileUrl, out.fileSize)
    const note = noteByCase.get(c.id)
    if (note?.trim()) {
      col.entries.push({
        caseId: c.id,
        caseNumber: c.caseNumber ?? c.id,
        path: `${outputFolder}output-note.txt`,
        source: { kind: 'text', content: note.trim() + '\n' },
        size: Buffer.byteLength(note),
      })
    }
    for (const p of previews.filter((x) => x.caseId === c.id)) col.add(c, previewFolder, p.fileName, p.fileUrl, p.fileSize ?? null)
  }
}

/** Client download: design output + previews (+ note) per case. */
export async function collectClientOutputEntries(rows: CaseRow[]) {
  const col = makeCollector()
  if (rows.length) await addOutputs(col, rows, '', 'preview/')
  for (const c of rows) {
    if (!col.entries.some((e) => e.caseId === c.id)) {
      col.skipped.push({ caseId: c.id, caseNumber: c.caseNumber, reason: 'No output or preview files uploaded' })
    }
  }
  return { entries: col.entries, skipped: col.skipped }
}

/** Internal download: the client/lab's uploads, optionally plus design outputs. */
export async function collectInternalEntries(rows: CaseRow[], include: InternalInclude) {
  const col = makeCollector()
  if (!rows.length) return { entries: col.entries, skipped: col.skipped }
  const ids = rows.map((r) => r.id)

  const [scanFiles, refFiles, teethLibs] = await Promise.all([
    include.scan
      ? db
          .select({
            caseId: files.caseId,
            fileName: files.fileName,
            fileUrl: files.r2Key,
            fileSize: files.sizeBytes,
          })
          .from(files)
          .innerJoin(profiles, eq(files.uploadedBy, profiles.id))
          .where(and(
            inArray(files.caseId, ids), eq(files.kind, 'scan'), isNull(files.deletedAt),
            notInArray(profiles.role, [...NON_LAB_UPLOADER_ROLES]),
          ))
          .orderBy(asc(files.createdAt))
          .then((r) => r.map((x) => ({ ...x, fileUrl: toProxyUrl(x.fileUrl) })))
      : Promise.resolve([]),
    include.reference ? listByCases(ids, 'reference') : Promise.resolve([]),
    include.teethLibrary ? pickPerCase(ids, 'teeth_library', 'latest') : Promise.resolve(new Map()),
  ])

  for (const c of rows) {
    for (const f of scanFiles.filter((x) => x.caseId === c.id)) {
      col.add(c, 'scan/', f.fileName, f.fileUrl, f.fileSize ?? null)
    }
    for (const f of refFiles.filter((x) => x.caseId === c.id)) {
      col.add(c, 'reference/', f.fileName, f.fileUrl, f.fileSize ?? null)
    }
    const lib = teethLibs.get(c.id)
    if (lib) col.add(c, 'teeth-library/', lib.fileName || fileNameFromUrl(lib.fileUrl), lib.fileUrl, null)
  }

  if (include.outputs) await addOutputs(col, rows, 'output/', 'preview/')

  for (const c of rows) {
    if (!col.entries.some((e) => e.caseId === c.id)) {
      col.skipped.push({ caseId: c.id, caseNumber: c.caseNumber, reason: 'No matching files' })
    }
  }
  return { entries: col.entries, skipped: col.skipped }
}

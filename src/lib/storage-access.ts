import { and, eq, ne, sql } from 'drizzle-orm'
import { db } from '@/src/db'
import { profiles, subUsers, type Profile } from '@/src/db/schema/profile'
import { keyFromProxyUrl } from '@/src/lib/r2-objects'
import { isSafeStoredFileUrl } from '@/src/lib/security/safe-url'
import { canLabUseKey, isCaseFileKey, storageFolder, type KeyRecord } from '@/src/lib/security/storage-rules'

/**
 * Database side of security/storage-rules.ts, for phase 2's tables.
 *
 * Phase 2 has no single files table: a stored file is referenced by its proxy URL from case_files,
 * case_preview_files, case_reference_files, case_hold_files, cases.output_file / preview_file /
 * teeth_library_file_url and chat_messages.file_url. The owning lab is always the case's client_id.
 */

export type StorageLab = Pick<Profile, 'id' | 'role' | 'labName'>

/** The lab a lab user works for: an owner's own record, or a sub-user's parent lab. Null for anyone else. */
export async function labOf(profile: Pick<Profile, 'id' | 'role' | 'labName'>): Promise<StorageLab | null> {
  if (profile.role === 'client') return profile
  if (profile.role !== 'subuser') return null
  const [lab] = await db
    .select({ id: profiles.id, role: profiles.role, labName: profiles.labName })
    .from(subUsers)
    .innerJoin(profiles, eq(profiles.id, subUsers.clientId))
    .where(and(eq(subUsers.id, profile.id), eq(profiles.role, 'client')))
    .limit(1)
  return lab ?? null
}

/**
 * The proxy URL the app stores for a key. Every writer builds it the same way
 * (`/api/cases/files?labName=<enc>&fileName=<enc>`), so an exact match finds every record of the key.
 */
export function proxyUrlForKey(key: string): string {
  const slash = key.indexOf('/')
  const labName = key.slice(0, slash)
  const fileName = key.slice(slash + 1)
  return `/api/cases/files?labName=${encodeURIComponent(labName)}&fileName=${encodeURIComponent(fileName)}`
}

/** 'withheld' until a milled case is delivered: only then the lab gets its design (see case-rules.ts). */
const designKind = (table: 'c', kind: 'output' | 'preview') => sql.raw(
  `CASE WHEN ${table}.service_type <> 'design_only' AND ${table}.status <> 'delivered' THEN 'withheld' ELSE '${kind}' END`,
)

/** Every record of this key, of any lab and kind. Each lookup is an equality on a hash index (migration 0060). */
export async function keyRecords(key: string): Promise<KeyRecord[]> {
  const url = proxyUrlForKey(key)
  const rows = await db.execute<{ client_id: string; kind: string }>(sql`
    SELECT c.client_id, 'scan' AS kind FROM case_files f JOIN cases c ON c.id = f.case_id WHERE f.file_url = ${url}
    UNION SELECT c.client_id, ${designKind('c', 'preview')} FROM case_preview_files f JOIN cases c ON c.id = f.case_id WHERE f.file_url = ${url}
    UNION SELECT c.client_id, 'reference' FROM case_reference_files f JOIN cases c ON c.id = f.case_id WHERE f.file_url = ${url}
    UNION SELECT c.client_id, 'hold' FROM case_hold_files f JOIN cases c ON c.id = f.case_id WHERE f.file_url = ${url}
    UNION SELECT c.client_id, ${designKind('c', 'output')} FROM cases c WHERE output_file = ${url}
    UNION SELECT c.client_id, ${designKind('c', 'preview')} FROM cases c WHERE preview_file = ${url}
    UNION SELECT client_id, 'teeth_library' FROM cases WHERE teeth_library_file_url = ${url}
    UNION SELECT c.client_id, 'chat' FROM chat_messages m JOIN cases c ON c.id = m.case_id WHERE m.file_url = ${url}
  `)
  return Array.from(rows, (r) => ({ clientId: r.client_id, kind: r.kind }))
}

export async function labCanUseKey(lab: StorageLab, key: string): Promise<boolean> {
  if (!isCaseFileKey(key)) return false
  const records = await keyRecords(key)
  // The design of a remake may be the released one of the first case, so another record can still allow it
  if (records.length > 0 && records.every((r) => r.kind === 'withheld' || r.kind === 'chat') && records.some((r) => r.kind === 'withheld')) return false

  let folderIsAnotherLabs = false
  if (records.length > 0 && !key.startsWith(`${storageFolder(lab)}/`)) {
    const [other] = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(and(eq(profiles.role, 'client'), eq(profiles.labName, key.slice(0, key.indexOf('/'))), ne(profiles.id, lab.id)))
      .limit(1)
    folderIsAnotherLabs = Boolean(other)
  }
  return canLabUseKey({ key, lab, records, folderIsAnotherLabs })
}

/**
 * A milling centre may read a file only when it is one of the files its case page shows (the case's
 * scans and milling uploads, preview files, output and preview, and the reference images Iconic shared), on a
 * case assigned to the centre for design or production. Everything else stays with the lab and staff.
 */
export async function millingCanUseKey(millingCenterId: string, key: string): Promise<boolean> {
  if (!isCaseFileKey(key)) return false
  const url = proxyUrlForKey(key)
  const rows = await db.execute<{ ok: number }>(sql`
    SELECT 1 AS ok FROM milling_case_assignments a
    WHERE (a.design_center_id = ${millingCenterId} OR a.production_center_id = ${millingCenterId})
      AND a.case_id IN (
        SELECT case_id FROM case_files WHERE file_url = ${url}
        UNION SELECT case_id FROM case_preview_files WHERE file_url = ${url}
        UNION SELECT id FROM cases WHERE output_file = ${url}
        UNION SELECT id FROM cases WHERE preview_file = ${url}
        UNION SELECT case_id FROM case_reference_files WHERE file_url = ${url} AND id = ANY(a.shared_reference_file_ids)
      )
    LIMIT 1
  `)
  return Array.from(rows).length > 0
}

/** A file link sent for this lab: one of our own links, to a file the lab may use. */
export async function labCanUseFileUrl(lab: StorageLab, url: unknown): Promise<boolean> {
  if (!isSafeStoredFileUrl(url)) return false
  const key = keyFromProxyUrl(url)
  return key === null || labCanUseKey(lab, key) // null: an older upload in our own Supabase storage
}

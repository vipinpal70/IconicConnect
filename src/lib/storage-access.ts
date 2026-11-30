import { and, eq, ne } from 'drizzle-orm'
import { db } from '@/src/db'
import { files } from '@/src/db/schema/files'
import { profiles, type Profile } from '@/src/db/schema/profile'
import { keyFromProxyUrl } from '@/src/lib/r2-objects'
import { isSafeStoredFileUrl } from '@/src/lib/security/safe-url'
import { canLabUseKey, isCaseFileKey, storageFolder } from '@/src/lib/security/storage-rules'

/** Database side of security/storage-rules.ts. */

export type StorageLab = Pick<Profile, 'id' | 'role' | 'labName'>

/** The lab a lab user works for: an owner's own record, or a sub-user's parent lab. Null for anyone else. */
export async function labOf(profile: Pick<Profile, 'id' | 'role' | 'labName' | 'clientId'>): Promise<StorageLab | null> {
  if (profile.role === 'client') return profile
  if (profile.role !== 'subuser' || !profile.clientId) return null
  const [lab] = await db
    .select({ id: profiles.id, role: profiles.role, labName: profiles.labName })
    .from(profiles)
    .where(and(eq(profiles.id, profile.clientId), eq(profiles.role, 'client')))
    .limit(1)
  return lab ?? null
}

export async function labCanUseKey(lab: StorageLab, key: string): Promise<boolean> {
  if (!isCaseFileKey(key)) return false
  const records = await db
    .selectDistinct({ clientId: files.clientId, kind: files.kind })
    .from(files)
    .where(eq(files.r2Key, key))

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

/** A file link sent for this lab: one of our own links, to a file the lab may use. */
export async function labCanUseFileUrl(lab: StorageLab, url: unknown): Promise<boolean> {
  if (!isSafeStoredFileUrl(url)) return false
  const key = keyFromProxyUrl(url)
  return key === null || labCanUseKey(lab, key) // null: an older upload in our own Supabase storage
}

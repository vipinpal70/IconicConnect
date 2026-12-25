import { eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { caseReferenceFiles, type Case } from '@/src/db/schema/case'
import type { Sharing } from './assignment'

/** The lab's own words on a case, or null. */
export function labNotes(subTypeData: unknown): string | null {
  const notes = (subTypeData as { notes?: unknown } | null)?.notes
  return typeof notes === 'string' && notes.trim() ? notes.trim() : null
}

const referenceFiles = (caseId: string) =>
  db
    .select({ id: caseReferenceFiles.id, fileName: caseReferenceFiles.fileName, fileUrl: caseReferenceFiles.fileUrl })
    .from(caseReferenceFiles)
    .where(eq(caseReferenceFiles.caseId, caseId))

/** What the person assigning a centre can choose to share: hidden from the centre until ticked. */
export async function sharingOptions(c: Pick<Case, 'id' | 'subTypeData'>) {
  return { labNotes: labNotes(c.subTypeData), images: await referenceFiles(c.id) }
}

/** Reads the choice from a request body. Only images of this case count; a missing field keeps the earlier choice. */
export async function readSharing(caseId: string, body: { shareNotes?: unknown; shareReferenceFileIds?: unknown }): Promise<Sharing> {
  const sharing: Sharing = {}
  if (typeof body.shareNotes === 'boolean') sharing.sharedNotes = body.shareNotes
  if (Array.isArray(body.shareReferenceFileIds)) {
    const wanted = new Set(body.shareReferenceFileIds)
    sharing.sharedReferenceFileIds = (await referenceFiles(caseId)).map((f) => f.id).filter((id) => wanted.has(id))
  }
  return sharing
}

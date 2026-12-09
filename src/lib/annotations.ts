import { NextResponse } from 'next/server'
import { desc, eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { profiles, type Profile } from '@/src/db/schema/profile'
import { annotationDocuments, annotationVersions } from '@/src/db/schema/annotation'
import { createClient } from '@/src/lib/supabase/server'
import { isLabRole } from '@/src/lib/case-access'
import type { AnnotationLayer } from '@/src/types/annotation'

/** Saved annotations are capped well below the request limit; a case rarely needs more than a few hundred KB. */
export const MAX_ANNOTATION_BYTES = 10 * 1024 * 1024

type Access = { userId: string } | { response: NextResponse }

/**
 * Who may open and save a case's 3D annotations: the same people who can open the case page.
 * Staff (admin portal) see any case; a lab (client or its sub-users) only its own cases.
 * Milling accounts have no case page with the viewer, so they get the same 404 as a case that isn't theirs.
 */
export async function annotationAccess(caseId: string): Promise<Access> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }

  const [profile] = await db
    .select({ id: profiles.id, role: profiles.role, userType: profiles.userType, createdBy: profiles.createdBy })
    .from(profiles)
    .where(eq(profiles.id, user.id))
    .limit(1)
  if (!profile) return { response: NextResponse.json({ error: 'Profile not found' }, { status: 404 }) }

  const [caseRecord] = await db.select({ clientId: cases.clientId }).from(cases).where(eq(cases.id, caseId)).limit(1)
  const notFound = { response: NextResponse.json({ error: 'Case not found' }, { status: 404 }) }
  if (!caseRecord) return notFound

  if (!canOpenCase(profile, caseRecord.clientId)) return notFound
  return { userId: user.id }
}

export function canOpenCase(
  profile: Pick<Profile, 'id' | 'role' | 'userType' | 'createdBy'>,
  caseClientId: string,
): boolean {
  if (profile.userType === 'admin_portal') return true
  if (profile.userType === 'lab_portal' && isLabRole(profile.role)) {
    const labId = profile.role === 'subuser' ? (profile.createdBy ?? profile.id) : profile.id
    return caseClientId === labId
  }
  return false
}

function layersOf(data: unknown): AnnotationLayer[] {
  const layers = (data as { layers?: unknown } | null)?.layers
  return Array.isArray(layers) ? (layers as AnnotationLayer[]) : []
}

export async function loadAnnotationDocument(caseId: string) {
  const [doc] = await db.select().from(annotationDocuments).where(eq(annotationDocuments.caseId, caseId)).limit(1)
  if (!doc) return { success: true, document: null, revision: 0 }
  return {
    success: true,
    document: {
      id: doc.id,
      caseId: doc.caseId,
      revision: doc.revision,
      schemaVersion: doc.schemaVersion,
      layers: layersOf(doc.documentData),
      createdAt: doc.createdAt.toISOString(),
      updatedAt: doc.updatedAt.toISOString(),
    },
    revision: doc.revision,
    updatedAt: doc.updatedAt.toISOString(),
  }
}

export async function listAnnotationVersions(caseId: string) {
  const rows = await db
    .select({
      id: annotationVersions.id,
      documentId: annotationVersions.documentId,
      revision: annotationVersions.revision,
      documentData: annotationVersions.documentData,
      savedAt: annotationVersions.savedAt,
      saverName: profiles.fullName,
    })
    .from(annotationVersions)
    .leftJoin(profiles, eq(annotationVersions.savedBy, profiles.id))
    .where(eq(annotationVersions.caseId, caseId))
    .orderBy(desc(annotationVersions.revision))
    .limit(30)

  return rows.map((v) => {
    const layers = layersOf(v.documentData)
    return {
      id: v.id,
      documentId: v.documentId,
      revision: v.revision,
      savedBy: v.saverName || 'User',
      savedAt: v.savedAt.toISOString(),
      layerCount: layers.length,
      annotationCount: layers.reduce((n, l) => n + (l.annotations?.length || 0), 0),
    }
  })
}

export type SaveInput = { schemaVersion: number; expectedRevision: number; layers: AnnotationLayer[] }

/** Checks the request body. Returns the parsed input or an error response. */
export function parseSaveBody(body: unknown): SaveInput | { response: NextResponse } {
  const bad = (error: string, status = 400) => ({ response: NextResponse.json({ error }, { status }) })
  if (!body || typeof body !== 'object') return bad('Invalid JSON payload')
  const b = body as Record<string, unknown>
  const schemaVersion = b.schemaVersion ?? 1
  const expectedRevision = b.expectedRevision ?? 0
  const layers = b.layers ?? []
  if (!Number.isInteger(schemaVersion) || (schemaVersion as number) < 1) return bad('Invalid schemaVersion')
  if (!Number.isInteger(expectedRevision) || (expectedRevision as number) < 0) return bad('Invalid expectedRevision')
  if (!Array.isArray(layers)) return bad('Invalid payload: layers must be an array')
  if (Buffer.byteLength(JSON.stringify(layers)) > MAX_ANNOTATION_BYTES) {
    return bad('Annotation payload exceeds maximum allowed size (10MB)', 413)
  }
  return { schemaVersion: schemaVersion as number, expectedRevision: expectedRevision as number, layers: layers as AnnotationLayer[] }
}

type SaveResult =
  | { conflict: false; documentId: string; revision: number; savedAt: string }
  | { conflict: true; currentRevision: number }

/** Postgres unique violation: another save created the document or wrote this revision first. */
function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; cause?: { code?: string } } | null
  return e?.code === '23505' || e?.cause?.code === '23505'
}

/**
 * Saves a new revision. The document row is locked for the whole transaction, so two saves of the same case
 * run one after the other and the second sees the first one's revision (and gets a conflict) instead of
 * both writing the same revision. Two first saves racing on a case with no document hit the unique case_id
 * and the loser also gets a conflict.
 */
export async function saveAnnotationDocument(caseId: string, userId: string, input: SaveInput): Promise<SaveResult> {
  const { schemaVersion, expectedRevision, layers } = input
  const documentData = { layers }
  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: annotationDocuments.id, revision: annotationDocuments.revision })
        .from(annotationDocuments)
        .where(eq(annotationDocuments.caseId, caseId))
        .limit(1)
        .for('update')
      const now = new Date()

      if (existing) {
        if (expectedRevision !== existing.revision) return { conflict: true, currentRevision: existing.revision }
        const revision = existing.revision + 1
        await tx
          .update(annotationDocuments)
          .set({ revision, schemaVersion, documentData, updatedBy: userId, updatedAt: now })
          .where(eq(annotationDocuments.id, existing.id))
        await tx.insert(annotationVersions).values({ documentId: existing.id, caseId, revision, documentData, savedBy: userId, savedAt: now })
        return { conflict: false, documentId: existing.id, revision, savedAt: now.toISOString() }
      }

      if (expectedRevision !== 0) return { conflict: true, currentRevision: 0 }
      const [inserted] = await tx
        .insert(annotationDocuments)
        .values({ caseId, revision: 1, schemaVersion, documentData, createdBy: userId, updatedBy: userId, createdAt: now, updatedAt: now })
        .returning({ id: annotationDocuments.id })
      await tx.insert(annotationVersions).values({ documentId: inserted.id, caseId, revision: 1, documentData, savedBy: userId, savedAt: now })
      return { conflict: false, documentId: inserted.id, revision: 1, savedAt: now.toISOString() }
    })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    const [doc] = await db
      .select({ revision: annotationDocuments.revision })
      .from(annotationDocuments)
      .where(eq(annotationDocuments.caseId, caseId))
      .limit(1)
    return { conflict: true, currentRevision: doc?.revision ?? 0 }
  }
}

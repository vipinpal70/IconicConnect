import { NextRequest, NextResponse } from 'next/server'
import { and, eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases, casePreviewFiles } from '@/src/db/schema/case'
import { profiles } from '@/src/db/schema/profile'
import { millingCaseAssignments } from '@/src/db/schema/milling'
import { requireMillingUser } from '@/src/lib/milling/portal-guard'
import { putLabFile } from '@/src/lib/r2-put'
import { caseScopedStorageName } from '@/src/lib/case-file-keys'
import { storageFolder } from '@/src/lib/security/storage-rules'
import { logActivity } from '@/src/lib/activity-log'
import { invalidateCasesCache, deleteCachedData } from '@/src/lib/redis-cache'

// A design-partner centre's output/preview file upload — case-flow-update-plan.md
// §6.2. Separate from /api/milling/cases/[id]/files (which is scoped to the
// PRODUCTION leg — manufacturing/QC photos) since this is design-leg-only and
// writes to cases.outputFile/previewFile (or case_preview_files) instead of
// case_files. A plain form upload to R2 (small files), not the chunked flow
// (/api/cases/upload), which only resolves a clientId for admin/client roles.
// Files go under the case's lab folder at a case-scoped key, like staff outputs.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireMillingUser(['milling_admin', 'milling_production'])
  if ('error' in auth) return auth.error

  try {
    const { id } = await params

    const [assignment] = await db
      .select()
      .from(millingCaseAssignments)
      .where(and(eq(millingCaseAssignments.caseId, id), eq(millingCaseAssignments.designCenterId, auth.millingCenterId)))
      .limit(1)

    if (!assignment) {
      return NextResponse.json({ error: 'Case not found or not assigned to your centre for design' }, { status: 404 })
    }

    const [caseForCache] = await db.select({ clientId: cases.clientId, status: cases.status }).from(cases).where(eq(cases.id, id)).limit(1)
    // After that the design is with QC or already approved: replacing it would skip the checklist
    if (caseForCache && caseForCache.status !== 'in_progress') {
      return NextResponse.json({ error: 'Design files can only be changed while the design is in progress' }, { status: 409 })
    }
    const [lab] = caseForCache
      ? await db.select({ id: profiles.id, role: profiles.role, labName: profiles.labName }).from(profiles).where(eq(profiles.id, caseForCache.clientId)).limit(1)
      : []
    if (!lab) return NextResponse.json({ error: 'Lab not found for case' }, { status: 400 })

    const formData = await req.formData()
    const file = formData.get('file') as File | null
    const kind = formData.get('kind') === 'preview' ? 'preview' : 'output'
    const note = typeof formData.get('note') === 'string' ? String(formData.get('note')).trim() : ''

    if (!file) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 })
    }

    let fileUrl: string
    try {
      fileUrl = await putLabFile(storageFolder(lab), caseScopedStorageName(kind, id, file.name.replace(/[\\/]/g, '_')), file)
    } catch (uploadError) {
      console.error('R2 upload error:', uploadError)
      return NextResponse.json({ error: 'Failed to upload file to storage' }, { status: 500 })
    }

    if (kind === 'output') {
      await db
        .update(cases)
        .set({ outputFile: fileUrl, outputNote: note || null, updatedAt: new Date() })
        .where(eq(cases.id, id))
    } else {
      await db.insert(casePreviewFiles).values({
        caseId: id,
        uploadedBy: auth.profile.id,
        fileName: file.name,
        fileUrl,
        fileType: file.type,
        fileSize: file.size,
      })
    }

    await Promise.all([
      invalidateCasesCache(caseForCache?.clientId, id).catch(() => {}),
      deleteCachedData(`case:detail:${id}`).catch(() => {}),
    ])

    await logActivity({
      actor: auth.profile,
      action: 'case.design_file_uploaded',
      caseId: id,
      details: { kind, fileName: file.name, note: note || null },
    }).catch((err) => console.error('[case.design_file_uploaded logActivity]', err))

    return NextResponse.json({ data: { fileUrl, kind } }, { status: 201 })
  } catch (error) {
    console.error('[milling/cases/[id]/design-files POST]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

import { NextRequest, NextResponse } from 'next/server'
import { and, eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { caseFiles, cases } from '@/src/db/schema/case'
import { profiles } from '@/src/db/schema/profile'
import { millingCaseAssignments } from '@/src/db/schema/milling'
import { requireMillingUser } from '@/src/lib/milling/portal-guard'
import { putLabFile } from '@/src/lib/r2-put'
import { uploadStorageName } from '@/src/lib/case-file-keys'
import { storageFolder } from '@/src/lib/security/storage-rules'
import { logActivity } from '@/src/lib/activity-log'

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
      .where(and(eq(millingCaseAssignments.caseId, id), eq(millingCaseAssignments.productionCenterId, auth.millingCenterId)))
      .limit(1)

    if (!assignment) {
      return NextResponse.json({ error: 'Case not found or not assigned to your centre' }, { status: 404 })
    }

    const formData = await req.formData()
    const file = formData.get('file') as File | null
    const note = typeof formData.get('note') === 'string' ? String(formData.get('note')).trim() : ''

    if (!file) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 })
    }

    // Stored with the case's other files, under its lab folder, at a unique key (R2; was Supabase Storage)
    const [lab] = await db
      .select({ id: profiles.id, role: profiles.role, labName: profiles.labName })
      .from(cases)
      .innerJoin(profiles, eq(profiles.id, cases.clientId))
      .where(eq(cases.id, id))
      .limit(1)
    if (!lab) return NextResponse.json({ error: 'Lab not found for case' }, { status: 400 })
    let fileUrl: string
    try {
      fileUrl = await putLabFile(storageFolder(lab), uploadStorageName(file.name.replace(/[\\/]/g, '_')), file)
    } catch (uploadError) {
      console.error('R2 upload error:', uploadError)
      return NextResponse.json({ error: 'Failed to upload file to storage' }, { status: 500 })
    }

    const [insertedFile] = await db
      .insert(caseFiles)
      .values({
        caseId: id,
        uploadedBy: auth.profile.id,
        fileName: file.name,
        fileUrl,
        note: note ? `Milling upload: ${note}` : 'Milling upload',
        fileType: file.type,
        fileSize: file.size,
      })
      .returning()

    await logActivity({
      actor: auth.profile,
      action: 'case.milling_file_uploaded',
      caseId: id,
      details: { fileName: file.name, note: note || null },
    }).catch((err) => console.error('[case.milling_file_uploaded logActivity]', err))

    return NextResponse.json({ data: insertedFile }, { status: 201 })
  } catch (error) {
    console.error('[milling/cases/[id]/files POST]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

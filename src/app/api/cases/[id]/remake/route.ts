import { NextRequest, NextResponse } from 'next/server'
import { eq, getTableColumns, sql } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases, caseFiles, casePreviewFiles, caseReferenceFiles } from '@/src/db/schema/case'
import { profiles } from '@/src/db/schema/profile'
import { requireAdmin } from '@/src/lib/milling/admin-guard'
import { expectedDate } from '@/src/lib/milling/due-date'
import { isMilled } from '@/src/lib/case-rules'
import { formatCaseNumber, getCasePrefix } from '@/src/lib/case-utils'
import { logActivity } from '@/src/lib/activity-log'
import { invalidateCasesCache } from '@/src/lib/redis-cache'
import { lightStaffBadge } from '@/src/lib/live/publish'
import { NotificationService } from '@/src/lib/notifications/notification-service'
import { NotificationType } from '@/src/lib/notifications/notification-events'

/**
 * Make a dispatched or delivered product again: a new case linked to the first one, with its files, free or
 * charged. `startAt: 'milling'` reuses the approved design, so only a milling centre has to be chosen;
 * `'beginning'` starts like a new upload. The files are shared, not copied: an object is only deleted once no
 * case points at it (see keyRecords).
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin()
  if ('error' in auth) return auth.error

  try {
    const { id } = await params
    const body = await req.json().catch(() => ({}))
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1000) : ''
    if (!reason) return NextResponse.json({ error: 'Please give a reason for the remake' }, { status: 400 })
    if (typeof body.charge !== 'boolean') return NextResponse.json({ error: 'Choose whether the lab is charged' }, { status: 400 })
    if (body.startAt !== 'milling' && body.startAt !== 'beginning') {
      return NextResponse.json({ error: 'startAt must be "milling" or "beginning"' }, { status: 400 })
    }
    const reuseDesign = body.startAt === 'milling'

    const [original] = await db.select().from(cases).where(eq(cases.id, id)).limit(1)
    if (!original) return NextResponse.json({ error: 'Case not found' }, { status: 404 })
    if (!isMilled(original.serviceType) || !['dispatched', 'delivered'].includes(original.status)) {
      return NextResponse.json({ error: 'Only a milled case that was dispatched or delivered can be remade' }, { status: 400 })
    }

    const remake = await db.transaction(async (tx) => {
      const seq = await tx.execute<{ n: string }>(sql`SELECT nextval('cases_number_seq') AS n`)
      const withDesign = reuseDesign && original.serviceType === 'design_milling'
      const [created] = await tx
        .insert(cases)
        .values({
          clientId: original.clientId,
          subuserId: original.subuserId,
          caseNumber: formatCaseNumber(getCasePrefix(original.category ?? ''), Number(seq[0].n)),
          category: original.category,
          subTypeData: original.subTypeData,
          serviceType: original.serviceType,
          preferredTeethLibrary: original.preferredTeethLibrary,
          teethLibraryFileUrl: original.teethLibraryFileUrl,
          teethLibraryFileName: original.teethLibraryFileName,
          shipTo: original.shipTo,
          qcId: original.qcId,
          dueDate: expectedDate(original.serviceType),
          remakeOfId: original.id,
          remakeReason: reason,
          chargePercent: body.charge ? null : 0,
          status: !reuseDesign ? 'scan_received' : withDesign ? 'internal_qc' : 'scan_verified',
          ...(withDesign
            ? {
                designerId: original.designerId,
                approvalChecklist: original.approvalChecklist,
                outputFile: original.outputFile,
                previewFile: original.previewFile,
                outputNote: original.outputNote,
              }
            : {}),
          createdBy: auth.profile.fullName || auth.profile.email || 'System',
        })
        .returning()

      // A centre's own uploads (photos of the first product) stay with the first case
      const files = await tx
        .select({ file: getTableColumns(caseFiles), uploaderType: profiles.userType })
        .from(caseFiles)
        .leftJoin(profiles, eq(profiles.id, caseFiles.uploadedBy))
        .where(eq(caseFiles.caseId, id))
      const scans = files.filter((f) => f.uploaderType !== 'milling_portal').map((f) => f.file)
      const [references, previews] = [
        await tx.select().from(caseReferenceFiles).where(eq(caseReferenceFiles.caseId, id)),
        withDesign ? await tx.select().from(casePreviewFiles).where(eq(casePreviewFiles.caseId, id)) : [],
      ]
      const forRemake = <T extends { id: string }>({ id: _id, ...row }: T) => ({ ...row, caseId: created.id })
      if (scans.length) await tx.insert(caseFiles).values(scans.map(forRemake))
      if (references.length) await tx.insert(caseReferenceFiles).values(references.map(forRemake))
      if (previews.length) await tx.insert(casePreviewFiles).values(previews.map(forRemake))
      return created
    })

    await Promise.all([
      logActivity({
        actor: auth.profile, action: 'case.remake_created', caseId: id,
        details: { remakeCaseId: remake.id, remakeCaseNumber: remake.caseNumber, reason, charge: body.charge, startAt: body.startAt },
      }),
      logActivity({
        actor: auth.profile, action: 'case.remake_created', caseId: remake.id,
        details: { remakeOfCaseId: id, remakeOfCaseNumber: original.caseNumber, reason, charge: body.charge, startAt: body.startAt },
      }),
      NotificationService.dispatch({
        type: NotificationType.CASE_STATUS_CHANGED,
        actorUserId: auth.profile.id,
        targetUserId: original.clientId,
        entityId: remake.id,
        entityType: 'case',
        title: `Remake started: ${remake.caseNumber}`,
        message: `Case ${original.caseNumber} is being made again as case ${remake.caseNumber}${body.charge ? '' : ', free of charge'}.`,
        link: '/client/cases',
      }).catch((err) => console.error('[remake] Failed to notify the lab:', err)),
    ])
    await invalidateCasesCache(original.clientId, [id, remake.id])
    await lightStaffBadge('cases')

    return NextResponse.json({ data: remake }, { status: 201 })
  } catch (error) {
    console.error('[cases/[id]/remake POST]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

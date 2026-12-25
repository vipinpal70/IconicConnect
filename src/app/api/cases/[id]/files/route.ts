import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/src/db';
import { cases, caseFiles } from '@/src/db/schema/case';
import { profiles } from '@/src/db/schema/profile';
import { createClient } from '@/src/lib/supabase/server';
import { denyMillingPortal, isLabRole } from '@/src/lib/case-access';
import { eq, getTableColumns } from 'drizzle-orm';
import { putLabFile } from '@/src/lib/r2-put';
import { uploadStorageName } from '@/src/lib/case-file-keys';
import { storageFolder } from '@/src/lib/security/storage-rules';
import { logActivity } from '@/src/lib/activity-log';
import { invalidateCasesCache } from '@/src/lib/redis-cache';

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Internal Server Error';
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const profileResult = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1);
    const profile = profileResult[0];

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    }
    const millingDenied = denyMillingPortal(profile);
    if (millingDenied) return millingDenied;

    const caseRecord = await db.select().from(cases).where(eq(cases.id, id)).limit(1).then(res => res[0]);

    if (!caseRecord) {
      return NextResponse.json({ error: 'Case not found' }, { status: 404 });
    }

    // Role checks for uploading files — sub-users share parent client's cases
    const effectiveClientId = profile.role === 'subuser' ? (profile.createdBy ?? profile.id) : profile.id;
    if ((profile.role === 'client' || profile.role === 'subuser') && caseRecord.clientId !== effectiveClientId) {
      return NextResponse.json({ error: 'Forbidden: You can only upload files to cases from your lab' }, { status: 403 });
    }

    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const note = typeof formData.get('note') === 'string' ? String(formData.get('note')).trim() : '';

    if (!file) {
      return NextResponse.json({ error: 'No file provided' }, { status: 400 });
    }

    // Stored under the case's lab folder at a unique key (R2; was Supabase Storage)
    const [clientProfile] = await db
      .select({ id: profiles.id, role: profiles.role, labName: profiles.labName })
      .from(profiles)
      .where(eq(profiles.id, caseRecord.clientId))
      .limit(1);
    if (!clientProfile) return NextResponse.json({ error: 'Lab not found for case' }, { status: 400 });
    let fileUrl: string;
    try {
      fileUrl = await putLabFile(storageFolder(clientProfile), uploadStorageName(file.name.replace(/[\\/]/g, '_')), file);
    } catch (uploadError) {
      console.error('R2 upload error:', uploadError);
      return NextResponse.json({ error: 'Failed to upload file to storage' }, { status: 500 });
    }

    const insertedFile = await db.insert(caseFiles).values({
      caseId: id,
      uploadedBy: user.id,
      fileName: file.name,
      fileUrl,
      note: note || null,
      fileType: file.type,
      fileSize: file.size,
    }).returning();

    await logActivity({
      actor: profile,
      action: 'case.file_uploaded',
      caseId: id,
      details: {
        caseNumber: caseRecord.caseNumber,
        fileName: file.name,
        note: note || null,
        fileType: file.type,
        fileSize: file.size,
      },
    });

    await invalidateCasesCache(caseRecord.clientId, id);

    return NextResponse.json({ data: insertedFile[0] }, { status: 201 });
  } catch (error: unknown) {
    console.error('Upload file error:', error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const profileResult = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1);
    const profile = profileResult[0];

    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    }
    const millingDenied = denyMillingPortal(profile);
    if (millingDenied) return millingDenied;

    const caseRecord = await db.select().from(cases).where(eq(cases.id, id)).limit(1).then(res => res[0]);

    if (!caseRecord) {
      return NextResponse.json({ error: 'Case not found' }, { status: 404 });
    }

    // Role checks for viewing files — sub-users share parent client's cases
    const effectiveClientIdGet = profile.role === 'subuser' ? (profile.createdBy ?? profile.id) : profile.id;
    if ((profile.role === 'client' || profile.role === 'subuser') && caseRecord.clientId !== effectiveClientIdGet) {
      return NextResponse.json({ error: 'Forbidden: You can only view files for cases from your lab' }, { status: 403 });
    }

    const rows = await db
      .select({ file: getTableColumns(caseFiles), uploaderType: profiles.userType })
      .from(caseFiles)
      .leftJoin(profiles, eq(profiles.id, caseFiles.uploadedBy))
      .where(eq(caseFiles.caseId, id));
    // A lab doesn't see what a milling centre uploaded: it isn't told that a centre works on its case
    const files = rows.filter((r) => !isLabRole(profile.role) || r.uploaderType !== 'milling_portal').map((r) => r.file);

    return NextResponse.json({ data: files });
  } catch (error: unknown) {
    console.error('Get case files error:', error);
    return NextResponse.json({ error: getErrorMessage(error) }, { status: 500 });
  }
}

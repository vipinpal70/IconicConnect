import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/src/db';
import { profiles } from '@/src/db/schema/profile';
import { createClient } from '@/src/lib/supabase/server';
import { eq } from 'drizzle-orm';
import { isValidRoleForType } from '@/src/lib/auth/role';
import { GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { r2, R2_BUCKET } from '@/src/lib/r2';
import { keyRecords, labCanUseKey, labOf } from '@/src/lib/storage-access';
import { isCaseFileKey } from '@/src/lib/security/storage-rules';

function objectKey(labName: string, fileName: string) {
  return `${labName}/${fileName}`;
}

export async function GET(req: NextRequest) {
  try {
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

    const { searchParams } = new URL(req.url);
    const labName = searchParams.get('labName');
    const fileName = searchParams.get('fileName');

    if (!labName || !fileName || labName.length > 300 || fileName.length > 600 || /[\u0000-\u001f]/.test(labName + fileName)) {
      return NextResponse.json({ error: 'Missing or invalid parameters' }, { status: 400 });
    }

    // System folders (database backups, staged uploads, support files, milling contracts) are off limits to
    // everyone here, staff too.
    const key = objectKey(labName, fileName);
    if (!isCaseFileKey(key)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Role-based security check
    let allowed = false;

    if (
      isValidRoleForType('admin_portal', profile.role) ||
      profile.role === 'qc' ||
      profile.role === 'designer' ||
      profile.role === 'account_manager'
    ) {
      allowed = true;
    } else {
      const lab = await labOf(profile);
      allowed = lab !== null && (await labCanUseKey(lab, key));
    }

    if (!allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Optional direct-to-R2 delivery (R2_DIRECT_DOWNLOADS=true): after the authorization above, redirect to a
    // short-lived presigned URL so the bytes go Cloudflare → browser instead of R2 → this server → nginx →
    // browser. Forced download + octet-stream keep the untrusted-content guarantees (and R2 is a different
    // origin from the app, so nothing can touch our cookies). HTML stays proxied below because it needs the
    // CSP sandbox. The bucket needs a CORS rule for this origin if any page fetch()es these URLs.
    // Off by default; not exercised in tests.
    {
      const lower = fileName.toLowerCase();
      const wantsHtml = lower.endsWith('.html') || lower.endsWith('.htm');
      if (process.env.R2_DIRECT_DOWNLOADS === 'true' && !wantsHtml) {
        const url = await getSignedUrl(
          r2,
          new GetObjectCommand({
            Bucket: R2_BUCKET,
            Key: key,
            ResponseContentType: 'application/octet-stream',
            ResponseContentDisposition: `attachment; filename="${encodeURIComponent(fileName)}"`,
          }),
          { expiresIn: 300 },
        );
        return new Response(null, { status: 302, headers: { Location: url, 'Cache-Control': 'private, no-store' } });
      }
    }

    let object;
    try {
      object = await r2.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }));
    } catch (err: any) {
      if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
        return NextResponse.json({ error: 'File not found' }, { status: 404 });
      }
      throw err;
    }

    if (!object.Body) {
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }

    // User-uploaded content is untrusted. It must never run with this app's origin (session cookies,
    // same-origin APIs), so:
    //  - everything except HTML is a forced download with nosniff
    //  - HTML (3D/preview viewers) is shown in a CSP sandbox WITHOUT allow-same-origin: scripts can run
    //    but get an opaque origin, so an uploaded page can't read cookies or call our API as the viewer
    const ext = fileName.lastIndexOf('.') >= 0 ? fileName.substring(fileName.lastIndexOf('.')).toLowerCase() : '';
    const isHtml = ext === '.html' || ext === '.htm';
    const safeName = encodeURIComponent(fileName);
    const contentType = isHtml ? 'text/html; charset=utf-8' : 'application/octet-stream';
    const disposition = isHtml ? `inline; filename="${safeName}"` : `attachment; filename="${safeName}"`;

    // Stream the R2 object body straight through to the client
    const webStream = (object.Body as any).transformToWebStream() as ReadableStream;

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Content-Disposition': disposition,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    if (typeof object.ContentLength === 'number') {
      headers['Content-Length'] = object.ContentLength.toString();
    }

    if (isHtml) {
      headers['Content-Security-Policy'] = "sandbox allow-scripts; frame-ancestors 'self'";
    } else {
      headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
    }

    return new Response(webStream, { headers });
  } catch (error: any) {
    console.error('File serve route error:', error);
    return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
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

    const { searchParams } = new URL(req.url);
    const labName = searchParams.get('labName');
    const fileName = searchParams.get('fileName');

    if (!labName || !fileName || labName.length > 300 || fileName.length > 600 || /[\u0000-\u001f]/.test(labName + fileName)) {
      return NextResponse.json({ error: 'Missing or invalid parameters' }, { status: 400 });
    }

    // System folders (database backups, staged uploads, support files, milling contracts) are off limits to
    // everyone here, staff too.
    const key = objectKey(labName, fileName);
    if (!isCaseFileKey(key)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // Role-based security check
    let allowed = false;

    if (
      isValidRoleForType('admin_portal', profile.role) ||
      profile.role === 'qc' ||
      profile.role === 'designer'
    ) {
      allowed = true;
    } else {
      const lab = await labOf(profile);
      allowed = lab !== null && (await labCanUseKey(lab, key));
    }

    if (!allowed) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    // This endpoint only discards an upload the user just made and then removed (before saving the case).
    // Anything a case, chat message or other record still points at must never be deleted here: older
    // uploads share flat `<lab>/<name>` keys, so a same-named file of another case would otherwise vanish.
    // Records are removed through their own endpoints; the orphan sweep reclaims their objects.
    if ((await keyRecords(key)).length > 0) {
      return NextResponse.json({ error: 'File is in use and cannot be deleted here' }, { status: 409 });
    }

    // DeleteObject is idempotent on R2 — it succeeds whether or not the key exists.
    await r2.send(new DeleteObjectCommand({ Bucket: R2_BUCKET, Key: key }));
    return NextResponse.json({ success: true, message: 'File deleted successfully' });
  } catch (error: any) {
    console.error('File delete route error:', error);
    return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}

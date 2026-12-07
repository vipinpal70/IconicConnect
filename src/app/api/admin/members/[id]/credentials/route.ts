import { createSetPasswordLink, setPasswordBlock } from '@/src/lib/security/set-password-link'
import { logAuthEvent } from '@/src/lib/auth/audit'
import { escapeHtml } from '@/src/lib/security/html'
import { validatePasswordStrength } from '@/src/lib/security/password'
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/src/db';
import { profiles } from '@/src/db/schema/profile';
import { supabaseAdmin } from '@/src/lib/supabase/admin';
import { createClient } from '@/src/lib/supabase/server';
import { eq } from 'drizzle-orm';
import { logActivity } from '@/src/lib/activity-log';
import { queueEmailSafely } from '@/src/lib/queue/jobs';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  const [actorProfile] = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1);

  if (!actorProfile) {
    return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
  }

  if (actorProfile?.role !== 'admin') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { password } = body;

    const passwordError = validatePasswordStrength(password);
    if (passwordError) {
      return NextResponse.json({ error: passwordError }, { status: 400 });
    }

    // 1. Get member email and name
    const results = await db.select().from(profiles).where(eq(profiles.id, id)).limit(1);
    const profile = results[0];

    if (!profile) {
      return NextResponse.json({ error: 'Member not found' }, { status: 404 });
    }

    // 2. Update password in Supabase Auth
    const { error: authError } = await supabaseAdmin.auth.admin.updateUserById(id, {
      password,
    });

    if (authError) {
      return NextResponse.json({ error: authError.message }, { status: 400 });
    }

    // 3. Send email with new credentials via Queue — queueEmailSafely never
    // throws, so a queue/Redis failure here can't 500 a request whose primary
    // action (the password change above) already succeeded.
    logAuthEvent({ event: 'pw_changed_by_admin', userId: id, actorId: actorProfile.id, email: profile.email, headers: req.headers, details: { sessionsRevoked: true } });

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
    const setLink = await createSetPasswordLink(profile.email);
    const { queued: emailQueued, error: emailError } = await queueEmailSafely({
      to: profile.email,
      subject: 'Your IconicConnect Password has been Reset',
      type: 'credentials',
      html: `
        <h1>New Password Generated</h1>
        <p>Hello ${escapeHtml(profile.fullName || profile.email)},</p>
        <p>Your password for IconicConnect has been reset by an administrator.</p>
        <p><strong>Login URL:</strong> ${appUrl}/auth/sign-in</p>
        <p><strong>Email:</strong> ${escapeHtml(profile.email)}</p>
        ${setPasswordBlock(setLink, appUrl)}
      `
    });
    if (!emailQueued) {
      console.error('[member.password_reset] Failed to queue credentials email:', emailError);
    }

    await logActivity({
      actor: actorProfile,
      action: 'member.password_reset',
      details: {
        memberId: id,
        email: profile.email,
        role: profile.role,
        emailQueued,
      },
    });

    return NextResponse.json({ success: true, emailQueued });
  } catch (error) {
    console.error('Error resetting credentials:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

import { NextRequest, NextResponse } from 'next/server';
import { isUniqueViolation } from '@/src/lib/db-errors'
import { logAuthEvent } from '@/src/lib/auth/audit';
import { db } from '@/src/db';
import { profiles } from '@/src/db/schema/profile';
import { supabaseAdmin } from '@/src/lib/supabase/admin';
import { createSetPasswordLink, setPasswordBlock } from '@/src/lib/security/set-password-link';
import { escapeHtml } from '@/src/lib/security/html';
import { validatePasswordStrength } from '@/src/lib/security/password';
import { createClient } from '@/src/lib/supabase/server';
import { eq, desc } from 'drizzle-orm';
import { parseStoredPhone, validateNationalPhone } from '@/src/lib/phone';
import { logActivity } from '@/src/lib/activity-log';
import { isValidRoleForType } from '@/src/lib/auth/role';
import { NotificationService } from '@/src/lib/notifications/notification-service';
import { NotificationType } from '@/src/lib/notifications/notification-events';
import { queueEmailSafely } from '@/src/lib/queue/jobs';
import { handleProfileCreated } from '@/src/lib/price-list';
import { deleteCachedData } from '@/src/lib/redis-cache';

// Helper to check if current user is admin
async function isAdmin() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;

  const results = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1);
  const profile = results[0];

  return profile?.role === 'admin';
}

// Helper to check if current user has portal access (admin, qc, designer, account_manager)
async function isPortalUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;

  const results = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1);
  const profile = results[0];

  return profile && isValidRoleForType('admin_portal', profile.role as any);
}

export async function GET(req: NextRequest) {
  if (!(await isPortalUser())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
  }

  const { searchParams } = new URL(req.url);
  const status = searchParams.get('status');

  try {
    const query = db.select().from(profiles).orderBy(desc(profiles.createdAt));
    
    // Exclude client and subuser roles from the team list
    const members = (await query).filter(m => !['client', 'subuser'].includes(m.role));
    
    const filteredMembers = status 
      ? members.filter(m => m.status === status)
      : members;

    return NextResponse.json(filteredMembers);
  } catch (error) {
    console.error('Error fetching members:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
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
    const { email, password, fullName, role, userType, phone } = body;

    const passwordError = validatePasswordStrength(password);
    if (!email || !password || !role || !userType) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }
    if (passwordError) {
      return NextResponse.json({ error: passwordError }, { status: 400 });
    }

    // Phone is optional when adding a member, but must be valid when given.
    if (phone) {
      const parsedPhone = parseStoredPhone(phone);
      const phoneError = validateNationalPhone(parsedPhone.countryCode, parsedPhone.nationalNumber);
      if (phoneError) {
        return NextResponse.json({ error: phoneError }, { status: 400 });
      }
    }

    // 1. Create user in Supabase Auth
    const { data: authData, error: authError } = await supabaseAdmin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { fullName, role, userType },
    });

    if (authError || !authData.user) {
      return NextResponse.json({ error: authError?.message || 'Failed to create auth user' }, { status: 400 });
    }

    // 2. Create profile in database
    try {
      await db.insert(profiles).values({
        id: authData.user.id,
        email,
        fullName,
        role,
        userType,
        phone: phone || null,
        status: 'active',
      });
    } catch (dbError: any) {
      // The auth user above was just created — if the profile fails to save,
      // it's left as an orphaned Auth account with no matching profile. Clean
      // it up so a duplicate-email attempt doesn't leave a ghost account behind.
      console.error('[admin/members] profile insert failed', dbError);
      await supabaseAdmin.auth.admin.deleteUser(authData.user.id).catch((delErr) =>
        console.error('[admin/members] failed to clean up orphaned auth user', delErr)
      );
      if (isUniqueViolation(dbError)) {
        return NextResponse.json({ error: 'A user with this email already exists.' }, { status: 409 });
      }
      return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
    }

    logAuthEvent({ event: 'account_created', userId: authData.user.id, actorId: user.id, email, headers: req.headers, details: { via: 'admin', role } });

    // Automatically seed default catalog and client price list
    await handleProfileCreated(authData.user.id, role, user.id).catch((err) =>
      console.error('[admin/members handleProfileCreated]', err)
    );

    // 2.5 Trigger Welcome in-app notification
    NotificationService.dispatch({
      type: NotificationType.WELCOME,
      actorUserId: user.id,
      targetUserId: authData.user.id,
      title: 'Welcome to the Team!',
      message: `Welcome to the IconicConnect team, ${fullName || email}! You have been onboarded as ${role.replace(/_/g, ' ')}.`,
      link: '/dashboard',
      metadata: { role },
    }).catch((err) => console.error('[member.created] Failed to send welcome notification:', err));

    // 3. Send credentials email
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
    const setLink = await createSetPasswordLink(email);
    const { queued: emailQueued, error: emailError } = await queueEmailSafely({
      to: email,
      subject: 'Your IconicConnect Login Credentials',
      type: 'credentials',
      html: `
        <div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:32px;border:1px solid #e5e7eb;border-radius:12px;">
          <h2 style="color:#065f46;margin-bottom:4px;">Your Account is Ready</h2>
          <p style="color:#6b7280;font-size:14px;margin-top:0;">Welcome to IconicConnect</p>
          <p style="color:#111827;">Hello <strong>${escapeHtml(fullName || email)}</strong>,</p>
          <p style="color:#374151;">An account has been created for you on IconicConnect as <strong>${role.replace(/_/g, ' ')}</strong>. Use the details below to get started.</p>
          <div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:16px;margin:20px 0;">
            <p style="margin:4px 0;font-size:14px;color:#374151;"><strong>Login URL:</strong> <a href="${appUrl}/auth/sign-in" style="color:#059669;">${appUrl}/auth/sign-in</a></p>
            <p style="margin:4px 0;font-size:14px;color:#374151;"><strong>Email:</strong> ${escapeHtml(email)}</p>
            ${setPasswordBlock(setLink, appUrl)}
          </div>
          <p style="color:#6b7280;font-size:13px;">Please change your password after your first login.</p>
        </div>
      `,
    });
    if (!emailQueued) {
      console.error('[member.created] Failed to queue credentials email:', emailError);
    }

    await logActivity({
      actor: actorProfile,
      action: 'member.created',
      details: {
        memberId: authData.user.id,
        email,
        fullName,
        role,
        userType,
        phone,
        emailQueued,
      },
    });

    // Invalidate clients list so the next fetch reflects the new member
    await deleteCachedData('clients:list:v2').catch(() => {})

    return NextResponse.json({ success: true, user: authData.user, emailQueued });
  } catch (error) {
    console.error('Error creating member:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

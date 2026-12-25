import { NextRequest, NextResponse } from 'next/server';
import { logAuthEvent } from '@/src/lib/auth/audit'
import { db } from '@/src/db';
import { profiles } from '@/src/db/schema/profile';
import { supabaseAdmin } from '@/src/lib/supabase/admin';
import { createClient } from '@/src/lib/supabase/server';
import { eq } from 'drizzle-orm';
import { logActivity } from '@/src/lib/activity-log';
import { parseStoredPhone, validateNationalPhone } from '@/src/lib/phone';
import { deleteCachedData, invalidateInvoiceCache } from '@/src/lib/redis-cache';
import { invoices } from '@/src/db/schema/invoice';
import { revokeAccess } from '@/src/lib/auth/auth-service';

type MemberUpdateData = {
  fullName?: string
  role?: 'client' | 'subuser' | 'admin' | 'qc' | 'account_manager' | 'designer' | 'consultant'
  status?: 'pending' | 'active' | 'inactive'
  phone?: string
  title?: string
  userType?: 'lab_portal' | 'admin_portal'
  updatedAt: Date
}

// The lab's address: where its milled cases go
const ADDRESS_LIMITS = { address: 255, city: 100, state: 100, postalCode: 20, country: 100 } as const
type AddressUpdate = Partial<Record<keyof typeof ADDRESS_LIMITS, string | null>>

type AuthMetadataUpdate = {
  fullName?: string
  role?: string
  userType?: string
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Get current user's profile to check role
  const [currentProfile] = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1);

  if (!currentProfile) {
    return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
  }
  
  const isAdmin = currentProfile?.role === 'admin';
  const isSelf = user.id === id;


  if (!isAdmin && !isSelf) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const results = await db.select().from(profiles).where(eq(profiles.id, id)).limit(1);
    const profile = results[0];

    if (!profile) {
      return NextResponse.json({ error: 'Member not found' }, { status: 404 });
    }

    return NextResponse.json(profile);
  } catch (error) {
    console.error('Error fetching member:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const [currentProfile] = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1);
  const isAdmin = currentProfile?.role === 'admin';
  const isSelf = user.id === id;


  if (!isAdmin && !isSelf) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const body = await req.json();
    const { fullName, role, status, phone, title, userType } = body;
    const parsedPhone = parseStoredPhone(phone)
    // Only when a phone is sent: the team page's on/off switch sends just the status
    const phoneError = phone === undefined ? null : validateNationalPhone(parsedPhone.countryCode, parsedPhone.nationalNumber)

    if (phoneError) {
      return NextResponse.json({ error: phoneError }, { status: 400 })
    }

    const addressUpdate: AddressUpdate = {};
    for (const [field, max] of Object.entries(ADDRESS_LIMITS) as [keyof typeof ADDRESS_LIMITS, number][]) {
      if (typeof body[field] === 'string') addressUpdate[field] = body[field].trim().slice(0, max) || null;
    }

    const updateData: MemberUpdateData & AddressUpdate = {
      fullName,
      phone,
      title,
      ...addressUpdate,
      updatedAt: new Date(),
    };

    // Only admins can change these sensitive fields
    if (isAdmin) {
      if (role) updateData.role = role;
      if (status) updateData.status = status;
      if (userType) updateData.userType = userType;
    }

    // Fetch existing profile to check status change and get email
    const [existingProfile] = await db.select().from(profiles).where(eq(profiles.id, id)).limit(1);

    // 1. Update Profile in database
    await db.update(profiles)
      .set(updateData)
      .where(eq(profiles.id, id));

    // Status or role changed: sign them out everywhere so old sessions can't come back with the old access
    if (
      (updateData.status && updateData.status !== existingProfile?.status) ||
      (updateData.role && updateData.role !== existingProfile?.role)
    ) {
      await revokeAccess(id).catch((e) => console.error('[members PATCH] session revoke failed', e));
      const changes: Record<string, { from: string | null; to: string | null }> = {};
      if (updateData.status && updateData.status !== existingProfile?.status) changes.status = { from: existingProfile?.status ?? null, to: updateData.status };
      if (updateData.role && updateData.role !== existingProfile?.role) changes.role = { from: existingProfile?.role ?? null, to: updateData.role };
      logAuthEvent({ event: 'role_changed', userId: id, actorId: user.id, email: existingProfile?.email ?? null, headers: req.headers, details: { changes, sessionsRevoked: true } });
    }

    // Check for approval (status changed from pending/inactive to active)
    if (isAdmin && status === 'active' && existingProfile?.status !== 'active') {
      try {
        const { NotificationService } = await import('@/src/lib/notifications/notification-service');
        const { NotificationType } = await import('@/src/lib/notifications/notification-events');
        await NotificationService.dispatch({
          type: NotificationType.WELCOME,
          actorUserId: user.id,
          targetUserId: id,
          title: 'Account Approved',
          message: `Hello ${existingProfile.fullName || existingProfile.email}, your IconicConnect account has been approved and is now active.`,
          link: '/dashboard',
          metadata: { role: existingProfile.role },
        });
      } catch (queueError) {
        console.error('Failed to process approval notifications:', queueError);
      }
    }

    // 2. Update Auth user if needed (e.g. metadata)
    const authUpdate: AuthMetadataUpdate = {};
    if (updateData.fullName) authUpdate.fullName = updateData.fullName;
    if (updateData.role) authUpdate.role = updateData.role;
    if (updateData.userType) authUpdate.userType = updateData.userType;

    if (Object.keys(authUpdate).length > 0) {
      await supabaseAdmin.auth.admin.updateUserById(id, {
        user_metadata: authUpdate,
      });
    }

    await Promise.all([
      deleteCachedData(`profile:${id}`),
      deleteCachedData(`client:${id}`),
      deleteCachedData('clients:list:v2'),
    ])

    // Cached invoices and billing pages hold a copy of the client's name, phone and address.
    const contactChanged =
      (fullName !== undefined && fullName !== existingProfile?.fullName) ||
      (phone !== undefined && phone !== existingProfile?.phone) ||
      Object.keys(addressUpdate).length > 0;
    if (existingProfile?.role === 'client' && contactChanged) {
      // The profile is already saved: a cache problem must not report the save as failed.
      try {
        const clientInvoices = await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.clientId, id));
        await Promise.all([
          invalidateInvoiceCache(id),
          ...clientInvoices.map((inv) => deleteCachedData(`invoice:${inv.id}`)),
        ]);
      } catch (cacheError) {
        console.error('[members PATCH] invoice cache refresh failed', cacheError);
      }
    }

    await logActivity({
      actor: currentProfile,
      action: 'member.updated',
      details: {
        memberId: id,
        previous: existingProfile
          ? {
              fullName: existingProfile.fullName,
              role: existingProfile.role,
              status: existingProfile.status,
              phone: existingProfile.phone,
              title: existingProfile.title,
              userType: existingProfile.userType,
            }
          : null,
        changes: {
          fullName: updateData.fullName,
          role: updateData.role,
          status: updateData.status,
          phone: updateData.phone,
          title: updateData.title,
          userType: updateData.userType,
          ...addressUpdate,
        },
      },
    });

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    console.error('Error updating member:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

export async function DELETE(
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

  if (user.id === id) {
    return NextResponse.json({ error: 'Admins cannot delete their own account' }, { status: 403 });
  }

  try {
    const [existingProfile] = await db.select().from(profiles).where(eq(profiles.id, id)).limit(1);

    // 1. Delete from Supabase Auth
    const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(id);
    if (authError) {
      return NextResponse.json({ error: authError.message }, { status: 400 });
    }
    logAuthEvent({ event: 'account_deleted', userId: null, actorId: user.id, email: existingProfile?.email ?? null, headers: req.headers, details: { role: existingProfile?.role ?? null } });

    await logActivity({
      actor: actorProfile,
      action: 'member.deleted',
      details: {
        memberId: id,
        email: existingProfile?.email ?? null,
        fullName: existingProfile?.fullName ?? null,
        role: existingProfile?.role ?? null,
        userType: existingProfile?.userType ?? null,
      },
    });

    // 2. Delete from Profile (Cascade should handle relations, but let's be explicit if needed)
    await db.delete(profiles).where(eq(profiles.id, id));

    await Promise.all([
      deleteCachedData(`profile:${id}`),
      deleteCachedData(`client:${id}`),
      deleteCachedData('clients:list:v2'),
    ])

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting member:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}

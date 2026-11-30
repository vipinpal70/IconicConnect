import { NextRequest, NextResponse } from 'next/server'
import { getEmail, revokeAccess } from '@/src/lib/auth/auth-service'
import { logAuthEvent } from '@/src/lib/auth/audit'
import { eq, getTableColumns } from 'drizzle-orm'
import { db } from '@/src/db'
import { profiles, users } from '@/src/db/schema/profile'
import { createClient } from '@/src/lib/auth/server'
import { getCachedData, setCachedData, deleteCachedData, invalidateCasesCache } from '@/src/lib/redis-cache'
import { logActivity } from '@/src/lib/activity-log'
import { deleteClientCompletely } from '@/src/lib/admin/delete-client'

const CLIENT_TTL = 3600 // 1 hour
const clientKey = (id: string) => `client:${id}`

async function requireAdmin() {
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()

  if (error || !user) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }

  const [profile] = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1)
  if (!profile) {
    return { error: NextResponse.json({ error: 'Profile not found' }, { status: 404 }) }
  }

  if (profile.role !== 'admin') {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  return { profile }
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAdmin()
    if ('error' in auth) return auth.error

    const { id } = await params
    const key = clientKey(id)

    const cached = await getCachedData<typeof profiles.$inferSelect & { email?: string }>(key)
    // Entries cached before email was included count as a miss and get replaced.
    if (cached?.email) {
      return NextResponse.json({ data: cached })
    }

    // Email lives in `users`, not `profiles`.
    const [client] = await db.select({ ...getTableColumns(profiles), email: users.email })
      .from(profiles)
      .innerJoin(users, eq(users.id, profiles.id))
      .where(eq(profiles.id, id))
      .limit(1)

    if (!client || client.role !== 'client') {
      return NextResponse.json({ error: 'Client not found' }, { status: 404 })
    }

    await setCachedData(key, client, CLIENT_TTL)
    return NextResponse.json({ data: client })
  } catch (error) {
    console.error('[admin/clients/[id] GET]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

async function invalidateClientCaches(id: string) {
  await Promise.all([
    deleteCachedData(clientKey(id)),
    deleteCachedData('clients:list:v2'),
  ])
}

// PATCH /api/admin/clients/[id] — deactivate / reactivate a client
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAdmin()
    if ('error' in auth) return auth.error

    const { id } = await params
    const [client] = await db.select().from(profiles).where(eq(profiles.id, id)).limit(1)
    if (!client || client.role !== 'client') {
      return NextResponse.json({ error: 'Client not found' }, { status: 404 })
    }

    const body = await req.json()

    if (body.status === undefined) {
      return NextResponse.json({ error: "Provide 'status'" }, { status: 400 })
    }

    const updates: { status?: 'active' | 'inactive'; updatedAt: Date } = {
      updatedAt: new Date(),
    }

    if (body.status !== undefined) {
      if (!['active', 'inactive'].includes(body.status)) {
        return NextResponse.json({ error: "status must be 'active' or 'inactive'" }, { status: 400 })
      }
      updates.status = body.status
    }

    const [updated] = await db
      .update(profiles)
      .set(updates)
      .where(eq(profiles.id, id))
      .returning()

    await invalidateClientCaches(id)

    // Sign out the owner and every sub-user: sessions remember "active" and would keep working for hours.
    // Repeating the request is safe and revokes again.
    let revoked: { accounts: number } | null = null
    if (updates.status === 'inactive') {
      try {
        revoked = await revokeAccess(id)
      } catch (err) {
        console.error('[admin/clients/[id] PATCH] session revoke failed', err)
        return NextResponse.json(
          { error: 'The client was deactivated, but people already signed in could not be signed out. Please try again.' },
          { status: 503 },
        )
      }
    }
    if (updates.status !== undefined && updates.status !== client.status) {
      logAuthEvent({
        event: 'role_changed', userId: id, actorId: auth.profile.id, email: await getEmail(id), headers: req.headers,
        details: { changes: { status: { from: client.status, to: updates.status } }, sessionsRevoked: revoked !== null, accounts: revoked?.accounts ?? 0 },
      })
    }

    if (updates.status !== undefined) {
      await logActivity({
        actor: auth.profile,
        action: updates.status === 'active' ? 'client.activated' : 'client.deactivated',
        details: { clientId: id, labName: client.labName, email: (await getEmail(client.id)) },
      }).catch((err) => console.error('[client status logActivity]', err))
    }

    return NextResponse.json({ data: updated })
  } catch (error) {
    console.error('[admin/clients/[id] PATCH]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// DELETE /api/admin/clients/[id] — permanently remove a client: every
// sub-user, case, file record, invoice, support ticket/callback, and
// activity-log entry linked to them, plus their (and their sub-users')
// Supabase Auth login. Irreversible — the admin UI gates this behind a
// confirmation dialog; there is no history-preserving fallback here anymore.
// Use PATCH { status: 'inactive' } to block access while keeping history.
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireAdmin()
    if ('error' in auth) return auth.error

    const { id } = await params
    const [client] = await db.select().from(profiles).where(eq(profiles.id, id)).limit(1)
    if (!client || client.role !== 'client') {
      return NextResponse.json({ error: 'Client not found' }, { status: 404 })
    }

    let result
    try {
      result = await deleteClientCompletely(id)
    } catch (dbError) {
      console.error('[admin/clients/[id] DELETE] cascade delete failed', dbError)
      return NextResponse.json(
        { error: 'Failed to delete client — nothing was changed.' },
        { status: 500 }
      )
    }

    await invalidateClientCaches(id)
    if (result.casesDeleted > 0) await invalidateCasesCache(id, result.caseIds)

    await logActivity({
      actor: auth.profile,
      action: 'client.deleted',
      details: {
        clientId: id,
        labName: client.labName,
        email: (await getEmail(client.id)),
        casesDeleted: result.casesDeleted,
        subUsersDeleted: result.subUserProfileIds.length,
        authDeleteErrors: result.authDeleteErrors,
      },
    }).catch((err) => console.error('[client.deleted logActivity]', err))

    if (result.authDeleteErrors.length > 0) {
      return NextResponse.json({
        success: true,
        warning: `Client data was deleted, but ${result.authDeleteErrors.length} login(s) could not be removed from Supabase Auth. Check server logs and remove them manually if needed.`,
      })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('[admin/clients/[id] DELETE]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

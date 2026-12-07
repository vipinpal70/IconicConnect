import { and, eq, or } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db } from '@/src/db'
import { authCredentials } from '@/src/db/schema/auth-credentials'
import { profiles } from '@/src/db/schema/profile'
import { destroyAllSessions } from './session'
import { hashPassword, verifyPassword } from './password-hash'

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export type SignInResult =
  | {
      ok: true
      userId: string
      role: string
      status: string
      createdBy: string | null
    }
  // `why`/`userId` are for the audit log ONLY: never put them in an HTTP response (no account enumeration).
  | { ok: false; reason: 'invalid'; why: 'unknown_email' | 'bad_password' | 'disabled'; userId: string | null }
  // `lab`: the account itself is fine, but the lab it belongs to isn't active
  | { ok: false; reason: 'blocked'; status: string; lab: boolean; userId: string }

const labProfile = alias(profiles, 'lab')

/**
 * Why this account may not be used right now, or null if it may. A sub-user needs an active lab too
 * (their lab is profiles.created_by, as in resolveClientId and the proxy).
 */
export async function blockedReason(userId: string): Promise<{ status: string; lab: boolean } | null> {
  const [row] = await db
    .select({ status: profiles.status, role: profiles.role, labStatus: labProfile.status })
    .from(profiles)
    .leftJoin(labProfile, eq(labProfile.id, profiles.createdBy))
    .where(eq(profiles.id, userId))
    .limit(1)
  if (!row) return { status: 'deleted', lab: false }
  if (row.status !== 'active') return { status: row.status ?? 'pending', lab: false }
  if (row.role === 'subuser' && row.labStatus !== 'active') return { status: row.labStatus ?? 'inactive', lab: true }
  return null
}

export async function signIn(emailInput: string, password: string): Promise<SignInResult> {
  const email = normalizeEmail(emailInput)
  const [row] = await db
    .select({
      userId: authCredentials.userId,
      email: authCredentials.email,
      passwordHash: authCredentials.passwordHash,
      bannedUntil: authCredentials.bannedUntil,
      deletedAt: authCredentials.deletedAt,
      role: profiles.role,
      status: profiles.status,
      createdBy: profiles.createdBy,
    })
    .from(authCredentials)
    .leftJoin(profiles, eq(profiles.id, authCredentials.userId))
    .where(eq(authCredentials.email, email))
    .limit(1)

  const verification = await verifyPassword(password, row?.passwordHash)
  if (!row) return { ok: false, reason: 'invalid', why: 'unknown_email', userId: null }
  if (!row.role || !row.status || !verification.valid) {
    return { ok: false, reason: 'invalid', why: 'bad_password', userId: row.userId }
  }
  if (row.deletedAt || (row.bannedUntil && row.bannedUntil > new Date())) {
    return { ok: false, reason: 'invalid', why: 'disabled', userId: row.userId }
  }
  const blocked = await blockedReason(row.userId)
  if (blocked) {
    return { ok: false, reason: 'blocked', ...blocked, userId: row.userId }
  }

  const passwordHash = verification.needsRehash
    ? await hashPassword(password)
    : row.passwordHash
  await db.update(authCredentials)
    .set({ passwordHash, lastLoginAt: new Date(), updatedAt: new Date() })
    .where(eq(authCredentials.userId, row.userId))

  return {
    ok: true,
    userId: row.userId,
    role: row.role,
    status: row.status,
    createdBy: row.createdBy,
  }
}

export async function createCredential(
  userId: string,
  emailInput: string,
  password: string,
): Promise<void> {
  const email = normalizeEmail(emailInput)
  await db.insert(authCredentials).values({
    userId,
    email,
    passwordHash: await hashPassword(password),
  })
}

export async function setPassword(userId: string, password: string): Promise<boolean> {
  const rows = await db.update(authCredentials)
    .set({
      passwordHash: await hashPassword(password),
      passwordChangedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(authCredentials.userId, userId))
    .returning({ userId: authCredentials.userId })

  if (!rows.length) return false
  await destroyAllSessions(userId)
  return true
}

/**
 * Signs an account out everywhere, and for a lab everyone in it. Call after its status or role changed: without
 * this, old sessions come back to life if the account is reactivated.
 */
export async function revokeAccess(userId: string): Promise<{ accounts: number }> {
  const people = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(or(eq(profiles.id, userId), and(eq(profiles.createdBy, userId), eq(profiles.role, 'subuser'))))
  const ids = new Set([userId, ...people.map((p) => p.id)])
  await Promise.all([...ids].map((id) => destroyAllSessions(id)))
  return { accounts: ids.size }
}

export async function deleteCredential(userId: string): Promise<void> {
  await db.delete(authCredentials).where(eq(authCredentials.userId, userId))
  await destroyAllSessions(userId)
}

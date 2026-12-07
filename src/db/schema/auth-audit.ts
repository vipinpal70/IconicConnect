import { bigint, customType, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { profiles } from './profile'

const inet = customType<{ data: string }>({ dataType: () => 'inet' })

/**
 * Append-only security trail (enforced by a DB trigger, see migration 0061). Never UPDATE/DELETE from code:
 * write through logAuthEvent() in lib/auth/audit.ts.
 */
export const authAuditLog = pgTable('auth_audit_log', {
  id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
  userId: uuid('user_id').references(() => profiles.id, { onDelete: 'set null' }), // affected account
  actorId: uuid('actor_id').references(() => profiles.id, { onDelete: 'set null' }), // admin who did it, when not the account itself
  email: text('email'),
  event: text('event').notNull(),
  ip: inet('ip'),
  userAgent: text('user_agent'),
  details: jsonb('details').$type<Record<string, unknown> | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  userTimeIdx: index('idx_audit_user_time').on(table.userId, table.createdAt.desc()),
  eventTimeIdx: index('idx_audit_event_time').on(table.event, table.createdAt.desc()),
}))

export type AuthAuditRow = typeof authAuditLog.$inferSelect

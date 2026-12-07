import { connection } from './queue/client';
import { publishCaseChange, recheckLabBadges } from './live/publish';
import { OPS_DASHBOARD_CACHE_KEYS } from './ops-dashboard-keys';

const DEFAULT_TTL = 3600; // 1 hour default cache time

export async function getCachedData<T>(key: string): Promise<T | null> {
  if (connection.status !== 'ready') {
    return null;
  }
  try {
    const cached = await connection.get(key);
    if (cached) {
      return JSON.parse(cached) as T;
    }
  } catch (error) {
    console.error(`[Redis Cache GET Error] Key: ${key}`, error);
  }
  return null;
}

export async function setCachedData<T>(
  key: string,
  data: T,
  ttlSeconds: number = DEFAULT_TTL
): Promise<void> {
  if (connection.status !== 'ready') {
    return;
  }
  try {
    await connection.set(key, JSON.stringify(data), 'EX', ttlSeconds);
  } catch (error) {
    console.error(`[Redis Cache SET Error] Key: ${key}`, error);
  }
}

export async function deleteCachedData(key: string): Promise<void> {
  if (connection.status !== 'ready') {
    return;
  }
  try {
    await connection.del(key);
  } catch (error) {
    console.error(`[Redis Cache DEL Error] Key: ${key}`, error);
  }
}

/**
 * Scan and delete all keys matching a specific pattern.
 * Note: Uses SCAN rather than KEYS to avoid blocking the Redis server thread.
 */
export async function deleteKeysByPattern(pattern: string): Promise<void> {
  if (connection.status !== 'ready') {
    return;
  }
  try {
    let cursor = '0';
    do {
      const [newCursor, keys] = await connection.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
      cursor = newCursor;
      if (keys.length > 0) {
        await connection.del(...keys);
      }
    } while (cursor !== '0');
  } catch (error) {
    console.error(`[Redis Cache Pattern DEL Error] Pattern: ${pattern}`, error);
  }
}

/**
 * Invalidates invoice and billing caches for a given client.
 * Pass invoiceId to also clear the single-invoice entry.
 */
export async function invalidateInvoiceCache(clientId: string, invoiceId?: string): Promise<void> {
  if (connection.status !== 'ready') return
  try {
    const keys: string[] = [
      'invoices:admin:all',
      'invoices:payments:admin',
      'billing:all',
      `invoices:client:${clientId}`,
    ]
    if (invoiceId) keys.push(`invoice:${invoiceId}`)
    await connection.del(...keys)
    await deleteKeysByPattern(`billing:client:${clientId}:*`)
  } catch (error) {
    console.error('[invalidateInvoiceCache]', error)
  }
}

/**
 * Invalidates notification caches for a user (list + unread count).
 */
export async function invalidateNotificationCache(userId: string): Promise<void> {
  if (connection.status !== 'ready') return
  try {
    // Direct DEL of the keys the UI actually uses — no keyspace SCAN (slow on managed Redis). Any other
    // list page/limit (API clients only) ages out via its 60s TTL.
    await connection.del(
      `notifications:${userId}:unread`,
      `notifications:${userId}:list:20:0`,
      `notifications:${userId}:list:5:0`,
      `sidebar-badges:${userId}`,
    )
  } catch (error) {
    console.error('[invalidateNotificationCache]', error)
  }
}

/**
 * Invalidates cases and dashboard caches for clients and admins
 */
/**
 * `caseIds`: the cases that changed. Their cached details go too, and only then do open browsers hear about it
 * (live updates), so what they fetch is the new state. Leave it out when it isn't known which: they reload.
 * `staffOnly`: labs see none of this change.
 */
export async function invalidateCasesCache(
  clientId?: string | null,
  caseIds?: string | string[],
  opts: { staffOnly?: boolean } = {},
): Promise<void> {
  if (connection.status !== 'ready') {
    console.warn(`[Redis Cache Invalidation] Redis is not ready. Skipping cache invalidation for Client: ${clientId || 'ALL'}`);
    return;
  }
  try {
    const keysToDelete: string[] = ['cases:base:admin', 'dashboard:admin:v2', 'analytics:admin', ...OPS_DASHBOARD_CACHE_KEYS];

    if (clientId) {
      keysToDelete.push(`cases:base:client:${clientId}`);
      keysToDelete.push(`dashboard:client:${clientId}`);
      await Promise.all([
        connection.del(...keysToDelete),
        deleteKeysByPattern(`cases:list:client:${clientId}:*`),
        deleteKeysByPattern('cases:list:admin:*'),   // admin view must also refresh
        deleteKeysByPattern(`analytics:client:${clientId}:*`),
      ]);
    } else {
      await connection.del(...keysToDelete);
      await Promise.all([
        deleteKeysByPattern('cases:list:client:*'),
        deleteKeysByPattern('cases:list:admin:*'),
        deleteKeysByPattern('dashboard:client:*'),
        deleteKeysByPattern('analytics:client:*'),
      ]);
    }

    const ids = caseIds === undefined ? [] : [caseIds].flat();
    if (ids.length) await connection.del(...ids.map((id) => `case:detail:${id}`));
    await publishCaseChange(opts.staffOnly ? null : clientId ?? null, ids);
    if (clientId && !opts.staffOnly) await recheckLabBadges(clientId); // "something about your cases changed"

    console.log(`[Redis Cache Invalidation] Invalidated cache for Client: ${clientId || 'ALL'}`);
  } catch (error) {
    console.error('[Redis Cache Invalidation Error]', error);
  }
}

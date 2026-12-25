import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { db } from '@/src/db'
import { profiles, subUsers } from '@/src/db/schema/profile'
import { serviceCatalog, clientPriceList } from '@/src/db/schema/price-list'
import type { ServiceType } from './case-status-mapping'

// Server-only module (imports '@/src/db'). Client-safe types/helpers
// (PriceListEntryFull, MergedPriceRow, mergeByServiceType) live in
// './price-list-shared' and are re-exported here for server-side
// convenience — "use client" components must import them directly from
// './price-list-shared' instead, never from this file, or the bundler
// will pull the postgres/drizzle db chain into the browser bundle.
export * from './price-list-shared'
import type { PriceListEntryFull } from './price-list-shared'

export async function resolveClientIdFromProfile(profileId: string, role: string) {
  if (role === 'client') return profileId
  if (role === 'subuser') {
    const [record] = await db.select().from(subUsers).where(eq(subUsers.profileId, profileId)).limit(1)
    return record?.clientId ?? null
  }
  return null
}

export type CatalogServiceType = 'design_only' | 'design_milling' | 'milling_only'

export function parseCatalogServiceType(value: string | null): CatalogServiceType {
  return value === 'design_milling' || value === 'milling_only' ? value : 'design_only'
}

export async function getPriceListForClient(
  clientId: string,
  serviceType: CatalogServiceType = 'design_only',
  includeInactive = false
): Promise<PriceListEntryFull[]> {
  // Always ensure every active catalog item has a row for this client.
  // onConflictDoNothing means existing custom prices are never overwritten.
  // seedClientPriceList reconciles the system catalog first (see its own
  // ensureServiceCatalogSeeded() call), so a client price list fetched
  // without ever hitting getServiceCatalog still picks up new catalog items.
  await seedClientPriceList(clientId)

  const rows = await db
    .select({
      id: clientPriceList.id,
      catalogItemId: clientPriceList.catalogItemId,
      category: serviceCatalog.category,
      subCategory: serviceCatalog.subCategory,
      unitType: serviceCatalog.unitType,
      defaultPrice: serviceCatalog.defaultPrice,
      price: clientPriceList.price,
      notes: clientPriceList.notes,
      sortOrder: serviceCatalog.sortOrder,
      isActive: serviceCatalog.isActive,
      isEnabled: clientPriceList.isEnabled,
    })
    .from(clientPriceList)
    .innerJoin(serviceCatalog, eq(clientPriceList.catalogItemId, serviceCatalog.id))
    .where(
      and(
        eq(clientPriceList.clientId, clientId),
        eq(serviceCatalog.serviceType, serviceType),
        includeInactive ? undefined : eq(serviceCatalog.isActive, true)
      )
    )
    .orderBy(serviceCatalog.sortOrder)

  return rows.map((row) => ({
    ...row,
    defaultPrice: Number(row.defaultPrice),
    price: Number(row.price),
  }))
}

export async function getServiceCatalog(
  serviceType: CatalogServiceType = 'design_only',
  includeInactive = false
): Promise<PriceListEntryFull[]> {
  // Reconcile any catalog items added to defaultItems since this DB was last
  // seeded — same "seed on read" pattern getPriceListForClient already uses
  // for seedClientPriceList below.
  await ensureServiceCatalogSeeded()

  const rows = await db
    .select()
    .from(serviceCatalog)
    .where(
      and(
        eq(serviceCatalog.serviceType, serviceType),
        includeInactive ? undefined : eq(serviceCatalog.isActive, true)
      )
    )
    .orderBy(serviceCatalog.sortOrder)

  return rows.map((row) => ({
    id: row.id,
    catalogItemId: row.id,
    category: row.category,
    subCategory: row.subCategory,
    unitType: row.unitType,
    defaultPrice: Number(row.defaultPrice),
    price: Number(row.defaultPrice),
    notes: null,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    isEnabled: true,
  }))
}

/**
 * Gives the lab a price row for every active product of its services, at today's default price. Rows it already
 * has are never touched. A new row starts switched off when its category is in `disabledCategories`, or when the
 * lab has every other product of that category switched off (e.g. a service enabled after sign-up).
 */
export async function seedClientPriceList(clientId: string, createdById?: string | null, disabledCategories: string[] = []) {
  await ensureServiceCatalogSeeded()

  // Only seed rows for the flows this client actually has enabled — this
  // used to select every active catalog row across all three service types
  // regardless of profiles.enabledServiceTypes, so e.g. a Design Only client
  // would silently also get Design + Milling / Milling Only rows seeded into
  // their price list the moment those flows had any active default pricing.
  // Read fresh on every call (not cached) so this also picks up a flow an
  // admin enables for the client *after* signup, the next time this runs —
  // see setClientEnabledServiceTypes below, which now calls this directly.
  const [client] = await db
    .select({ enabledServiceTypes: profiles.enabledServiceTypes })
    .from(profiles)
    .where(eq(profiles.id, clientId))
    .limit(1)
  const enabledServiceTypes = (
    client?.enabledServiceTypes?.length ? client.enabledServiceTypes : ['design_only']
  ) as CatalogServiceType[]

  const catalog = await db
    .select()
    .from(serviceCatalog)
    .where(and(eq(serviceCatalog.isActive, true), inArray(serviceCatalog.serviceType, enabledServiceTypes)))
    .orderBy(serviceCatalog.sortOrder)

  const existing = await db
    .select({ catalogItemId: clientPriceList.catalogItemId, isEnabled: clientPriceList.isEnabled, category: serviceCatalog.category })
    .from(clientPriceList)
    .innerJoin(serviceCatalog, eq(clientPriceList.catalogItemId, serviceCatalog.id))
    .where(eq(clientPriceList.clientId, clientId))
  const existingIds = new Set(existing.map((row) => row.catalogItemId))
  const missing = catalog.filter((item) => !existingIds.has(item.id))
  if (missing.length === 0) return

  const enabledCategories = new Set(existing.filter((row) => row.isEnabled).map((row) => row.category))
  const off = new Set([
    ...disabledCategories,
    ...existing.map((row) => row.category).filter((category) => !enabledCategories.has(category)),
  ])

  await db
    .insert(clientPriceList)
    .values(
      missing.map((item) => ({
        clientId,
        catalogItemId: item.id,
        price: item.defaultPrice,
        isEnabled: !off.has(item.category),
        createdBy: createdById ?? null,
      }))
    )
    .onConflictDoNothing()
}

/** What a changed default price means for the labs that already have their own price for that product. */
export type DefaultPriceChange = {
  id: string
  category: string
  subCategory: string
  serviceType: ServiceType
  from: number
  to: number
  labs: { total: number; atNewPrice: number; lower: number; higher: number }
}

/** Changes the defaults only: the price a lab already has is never changed here. */
export async function updateCatalogDefaultPrices(
  items: Array<{ id: string; defaultPrice: number }>
): Promise<DefaultPriceChange[]> {
  if (items.length === 0) return []

  const before = await db.select().from(serviceCatalog).where(inArray(serviceCatalog.id, items.map((item) => item.id)))
  const changed = before.flatMap((row) => {
    const to = Number(Number(items.find((item) => item.id === row.id)!.defaultPrice).toFixed(2))
    return Number(row.defaultPrice) === to ? [] : [{ row, to }]
  })

  await db.transaction(async (tx) => {
    for (const item of items) {
      await tx
        .update(serviceCatalog)
        .set({
          defaultPrice: Number(item.defaultPrice).toFixed(2),
          updatedAt: new Date(),
        })
        .where(eq(serviceCatalog.id, item.id))
    }
  })
  if (changed.length === 0) return []

  // Only labs that can order the product: the service is theirs and the product is not switched off
  const prices = await db
    .select({ catalogItemId: clientPriceList.catalogItemId, price: clientPriceList.price })
    .from(clientPriceList)
    .innerJoin(serviceCatalog, eq(clientPriceList.catalogItemId, serviceCatalog.id))
    .innerJoin(profiles, eq(clientPriceList.clientId, profiles.id))
    .where(and(
      inArray(clientPriceList.catalogItemId, changed.map(({ row }) => row.id)),
      eq(clientPriceList.isEnabled, true),
      eq(profiles.role, 'client'),
      ne(profiles.status, 'inactive'),
      sql`${serviceCatalog.serviceType}::text = any(${profiles.enabledServiceTypes}::text[])`
    ))

  return changed.map(({ row, to }) => {
    const labPrices = prices.filter((p) => p.catalogItemId === row.id).map((p) => Number(p.price))
    return {
      id: row.id,
      category: row.category,
      subCategory: row.subCategory,
      serviceType: row.serviceType as ServiceType,
      from: Number(row.defaultPrice),
      to,
      labs: {
        total: labPrices.length,
        atNewPrice: labPrices.filter((p) => p === to).length,
        lower: labPrices.filter((p) => p < to).length,
        higher: labPrices.filter((p) => p > to).length,
      },
    }
  })
}

export async function updateCatalogActiveStatus(
  items: Array<{ id: string; isActive: boolean }>
) {
  if (items.length === 0) return

  await db.transaction(async (tx) => {
    for (const item of items) {
      await tx
        .update(serviceCatalog)
        .set({
          isActive: item.isActive,
          updatedAt: new Date(),
        })
        .where(eq(serviceCatalog.id, item.id))
    }
  })
}

export async function updateClientPriceList(
  clientId: string,
  items: Array<{ catalogItemId: string; price: number; notes?: string | null; isEnabled?: boolean }>,
  createdById: string
) {
  if (items.length === 0) return []

  return await db.transaction(async (tx) => {
    const results = []
    for (const item of items) {
      const priceStr = Number(item.price).toFixed(2)
      const isEnabled = item.isEnabled ?? true

      const [row] = await tx
        .insert(clientPriceList)
        .values({
          clientId,
          catalogItemId: item.catalogItemId,
          price: priceStr,
          notes: item.notes?.trim() || null,
          isEnabled,
          createdBy: createdById,
        })
        .onConflictDoUpdate({
          target: [clientPriceList.clientId, clientPriceList.catalogItemId],
          set: {
            price: priceStr,
            notes: item.notes?.trim() || null,
            ...(item.isEnabled !== undefined ? { isEnabled: item.isEnabled } : {}),
            updatedAt: new Date(),
          },
        })
        .returning()

      if (row) results.push(row)
    }
    return results
  })
}

export async function getClientEnabledServiceTypes(clientId: string): Promise<ServiceType[]> {
  const [row] = await db
    .select({ enabledServiceTypes: profiles.enabledServiceTypes })
    .from(profiles)
    .where(eq(profiles.id, clientId))
    .limit(1)

  return (row?.enabledServiceTypes ?? ['design_only']) as ServiceType[]
}

export async function setClientEnabledServiceTypes(clientId: string, types: ServiceType[]) {
  if (types.length === 0) {
    throw new Error('A client must have at least one enabled service type')
  }

  await db
    .update(profiles)
    .set({ enabledServiceTypes: types, updatedAt: new Date() })
    .where(eq(profiles.id, clientId))

  // Seed price-list rows for any newly-enabled flow immediately, rather than
  // waiting for this client to happen to open that flow's price list page
  // (getPriceListForClient's lazy seedClientPriceList call would eventually
  // catch it, but there's no reason to make it wait).
  await seedClientPriceList(clientId).catch((err) =>
    console.error('[setClientEnabledServiceTypes] Failed to seed price list for newly enabled flow(s):', err)
  )
}

// Reconciles the service_catalog table against `defaultItems` below — safe to
// call on every request, not just once from empty. Uses onConflictDoNothing
// keyed on (category, subCategory, serviceType), so existing rows (including
// admin-edited prices) are never touched; only rows for *new* items added to
// this list in a later release get inserted. This is what makes adding a new
// category/sub-category here alone enough — no separate one-off backfill
// script is needed for plain catalog-row additions going forward (see
// 3d-model-implement-plan.md — the "3D Model" rows below originally required
// scripts/seed-3d-model-catalog.mjs to run manually because this function
// used to bail out early once the table was non-empty).
export async function ensureServiceCatalogSeeded() {
  // Seed default catalog items (23 original + additions since)
  const defaultItems = [
    { category: 'Crown & Bridge', subCategory: 'Crown', unitType: 'per_tooth' as const, defaultPrice: '4.00', sortOrder: 1 },
    { category: 'Crown & Bridge', subCategory: 'Bridge', unitType: 'per_tooth' as const, defaultPrice: '5.00', sortOrder: 2 },
    { category: 'Crown & Bridge', subCategory: 'Cutback', unitType: 'per_tooth' as const, defaultPrice: '5.00', sortOrder: 3 },
    { category: 'Crown & Bridge', subCategory: 'Coping', unitType: 'per_tooth' as const, defaultPrice: '5.00', sortOrder: 4 },
    { category: 'Crown & Bridge', subCategory: 'Screw Retained', unitType: 'per_tooth' as const, defaultPrice: '10.00', sortOrder: 5 },
    { category: 'Crown & Bridge', subCategory: 'In-Lay', unitType: 'per_tooth' as const, defaultPrice: '15.00', sortOrder: 6 },
    { category: 'Crown & Bridge', subCategory: 'On-Lay', unitType: 'per_tooth' as const, defaultPrice: '20.00', sortOrder: 7 },
    { category: 'Implants', subCategory: 'Robotic', unitType: 'per_tooth' as const, defaultPrice: '4.00', sortOrder: 8 },
    { category: 'Implants', subCategory: 'Ti-Base', unitType: 'per_tooth' as const, defaultPrice: '4.00', sortOrder: 9 },
    { category: 'Implants', subCategory: 'Custom', unitType: 'per_tooth' as const, defaultPrice: '4.00', sortOrder: 10 },
    { category: 'Appliances', subCategory: 'Night Guards', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 11 },
    { category: 'Appliances', subCategory: 'Sport Guards', unitType: 'per_arch' as const, defaultPrice: '20.00', sortOrder: 12 },
    { category: 'Appliances', subCategory: 'Mouth Guards', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 13 },
    { category: 'Appliances', subCategory: 'NTI', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 14 },
    { category: 'Dentures', subCategory: 'Reference Denture', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 15 },
    { category: 'Dentures', subCategory: 'Copy Denture', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 16 },
    { category: 'Dentures', subCategory: 'Immediate Denture', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 17 },
    { category: 'Dentures', subCategory: 'Full Denture', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 18 },
    { category: 'Dentures', subCategory: 'Partial Denture', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 19 },
    { category: 'Cosmetics', subCategory: 'Digital Wax Up', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 20 },
    { category: 'Cosmetics', subCategory: 'Veneers', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 21 },
    { category: 'Cosmetics', subCategory: 'Snap on Smile', unitType: 'per_arch' as const, defaultPrice: '15.00', sortOrder: 22 },
    { category: 'Model', subCategory: '3D Model', unitType: 'per_case' as const, defaultPrice: '4.00', sortOrder: 23 },
    { category: '3D Model', subCategory: 'Full Arch Model', unitType: 'per_case' as const, defaultPrice: '3.50', sortOrder: 24 },
    { category: '3D Model', subCategory: 'Quad Model', unitType: 'per_case' as const, defaultPrice: '3.50', sortOrder: 25 },
    { category: '3D Model', subCategory: 'Contact Model', unitType: 'per_case' as const, defaultPrice: '3.50', sortOrder: 26 },
    { category: '3D Model', subCategory: 'Horse Shoe Model', unitType: 'per_case' as const, defaultPrice: '3.50', sortOrder: 27 },
    { category: '3D Model', subCategory: 'Implant Model', unitType: 'per_case' as const, defaultPrice: '3.50', sortOrder: 28 },
    { category: '3D Model', subCategory: 'Die', unitType: 'per_tooth' as const, defaultPrice: '0.50', sortOrder: 29 },
    { category: '3D Model', subCategory: 'Articulator', unitType: 'per_case' as const, defaultPrice: '0.50', sortOrder: 30 },
    { category: '3D Model', subCategory: 'Drain Holes', unitType: 'per_case' as const, defaultPrice: '0.00', sortOrder: 31 },
    { category: 'Implant Bars', subCategory: 'Implant Bars', unitType: 'per_tooth' as const, defaultPrice: '4.00', sortOrder: 32 },
  ]

  await db
    .insert(serviceCatalog)
    .values([
      ...defaultItems,
      // Milling prices are Iconic's decision: the rows start switched off until Admin sets a price and turns them on
      ...(['design_milling', 'milling_only'] as const).flatMap((serviceType) =>
        defaultItems.map((item) => ({ ...item, serviceType, isActive: false }))
      ),
    ])
    .onConflictDoNothing()
}

export async function handleProfileCreated(profileId: string, role: string, createdById?: string | null, disabledCategories: string[] = []) {
  // Ensure the default price list is populated
  await ensureServiceCatalogSeeded()

  // For client profiles, automatically seed the allocated client price list
  if (role === 'client') {
    await seedClientPriceList(profileId, createdById, disabledCategories)
  }
}

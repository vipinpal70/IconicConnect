import {
  pgTable,
  uuid,
  varchar,
  timestamp,
  pgEnum,
  text,
  integer,
  bigint,
  jsonb,
  boolean,
  date,
  smallint,
  index,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { profiles } from './profile'

export const caseStatusEnum = pgEnum('case_status', [
  'scan_received',           // 1. Scan received
  'allocated_to_designer',   // 2. Allocated to designer
  'scan_verified',           // 3. Scan verified
  'scan_not_verified',       // 4. Scan not verified
  'in_progress',             // 5. In progress (work started)
  'internal_qc',             // 6. Internal QC
  'submitted_to_client',     // 7. Submitted to the client
  'on_hold',                 // 8. Hold / failed
  'client_feedback',         // 9. Client feedback / rejected
  'approved',                // 10. Approved
  // Design + Milling only — design approved, now with a milling centre
  'ready_for_milling',       // 10a. Package sent to milling centre
  'milling_in_progress',     // 10b. Milling centre has started manufacturing
  'milling_qc',              // 10c. QC at milling centre
  'packaging',               // 10d. Milling centre is packaging
  'dispatched',              // 10e. Shipped by milling centre — carrier has picked up
  'delivered',               // 11. Delivered
  'cancelled',               // 12. Cancelled
  'change_requested',        // 13. Change requested
  'client_reject',           // 14. Client rejected case
])

export const serviceTypeEnum = pgEnum('service_type', ['design_only', 'design_milling', 'milling_only'])

// Who is doing the design work on this case — 'internal' (a designer/qc
// profile, via cases.designerId) or 'partner' (a Design-capable Milling
// Centre, via milling_case_assignments.designCenterId). A denormalized
// read-optimization, not a second source of truth — see
// case-flow-update-plan.md §5.2. Always 'internal' for milling_only cases,
// which have no design phase at all.
export const designSourceEnum = pgEnum('design_source', ['internal', 'partner'])

export const CASE_LIFECYCLE_STEPS = [
  'Submitted',
  'In Validation',
  'In Design',
  'Internal QC',
  'Pending Client Approval',
  'Completed',
  'In Production',   // Design + Milling only — milling centre stages through delivery
] as const

export const CASE_STATUS_TO_LIFECYCLE_STEP: Record<
  typeof caseStatusEnum.enumValues[number],
  (typeof CASE_LIFECYCLE_STEPS)[number]
> = {
  scan_received: 'Submitted',
  scan_not_verified: 'In Validation',
  scan_verified: 'In Validation',
  allocated_to_designer: 'Submitted',
  in_progress: 'In Design',
  internal_qc: 'Internal QC',
  submitted_to_client: 'Pending Client Approval',
  client_feedback: 'In Design',
  on_hold: 'In Validation',
  approved: 'Completed',
  ready_for_milling: 'In Production',
  milling_in_progress: 'In Production',
  milling_qc: 'In Production',
  packaging: 'In Production',
  dispatched: 'In Production',
  delivered: 'Completed',
  cancelled: 'Completed',
  change_requested: 'Pending Client Approval',
  client_reject: 'Completed',
}

export const CLIENT_STATUS_LABELS: Record<typeof caseStatusEnum.enumValues[number], string> = {
  scan_received: 'Case Submitted',
  scan_not_verified: 'In Validation',
  scan_verified: 'Validated',
  allocated_to_designer: 'In Design',
  in_progress: 'In Design',
  internal_qc: 'Internal QC',
  submitted_to_client: 'Client Review',
  client_feedback: 'Feedback',
  on_hold: 'On Hold',
  approved: 'Case Approved',
  ready_for_milling: 'In Production',
  milling_in_progress: 'In Production',
  milling_qc: 'In Production',
  packaging: 'In Production',
  dispatched: 'Shipped',
  delivered: 'Completed',
  cancelled: 'Cancelled',
  change_requested: 'Change Requested',
  client_reject: 'Rejected',
}

export const INTERNAL_STATUS_LABELS: Record<typeof caseStatusEnum.enumValues[number], string> = {
  scan_received: 'Scan Received',
  scan_not_verified: 'Scan Rejected',
  scan_verified: 'Scan Verified',
  allocated_to_designer: 'Allocated (Designer)',
  in_progress: 'In Progress',
  internal_qc: 'Internal QC',
  submitted_to_client: 'Submitted to Client',
  client_feedback: 'Client Feedback',
  on_hold: 'On Hold',
  approved: 'Approved',
  ready_for_milling: 'Ready for Milling',
  milling_in_progress: 'Milling in Progress',
  milling_qc: 'Milling QC',
  packaging: 'In Production',
  dispatched: 'Dispatched',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  change_requested: 'Change Requested',
  client_reject: 'Rejected',
}

/**
 * Cases are editable (by client/subuser) only BEFORE work starts.
 * Once a case reaches 'in_progress' or beyond, only admins can modify it.
 */
export const EDITABLE_STATUSES: Array<typeof caseStatusEnum.enumValues[number]> = [
  'scan_received',
  'allocated_to_designer',
  'scan_verified',
  'scan_not_verified',
]

/**
 * Statuses a case may NOT be deleted in, for ANY role (admin included):
 *  - approved, the milling stages after it, and delivered: billable work, deleting would lose revenue and analytics;
 *  - submitted_to_client: the lab is reviewing it and the auto-approve clock is running.
 * Cancel the case instead (it keeps the history). Clients are additionally limited to EDITABLE_STATUSES.
 */
export const NON_DELETABLE_STATUSES: Array<typeof caseStatusEnum.enumValues[number]> = [
  'submitted_to_client',
  'approved',
  'ready_for_milling',
  'milling_in_progress',
  'milling_qc',
  'packaging',
  'dispatched',
  'delivered',
]

export type CaseTimelineEvent = {
  id: string
  action: string
  label: string
  actor: string
  actionAt: string
  actionTime?: string
  // Optional client-facing override — some internal events (e.g. milling
  // centre assignment/shipment) must never surface milling terminology or
  // shipment detail to the dental lab. Defaults to `label` when absent.
  clientLabel?: string
  clientHidden?: boolean
  // Shown to the lab instead of `actor`: it never learns that a milling centre works on its case
  clientActor?: string
}

export type ShipTo = Partial<Record<'name' | 'phone' | 'address' | 'city' | 'state' | 'postalCode' | 'country', string>>

export const cases = pgTable('cases', {
  id: uuid('id').primaryKey().defaultRandom(),

  // Ownership
  clientId: uuid('client_id').references(() => profiles.id).notNull(),
  subuserId: uuid('subuser_id').references(() => profiles.id),
  createdBy: varchar('created_by', { length: 255 }),

  caseNumber: varchar('case_number', { length: 50 }).unique(),

  // Dynamic Type
  category: varchar('category', { length: 100 }),
  subTypeData: jsonb('sub_type_data'),

  // Status
  status: caseStatusEnum('status').default('scan_received').notNull(),
  serviceType: serviceTypeEnum('service_type').default('design_only').notNull(),
  designSource: designSourceEnum('design_source').default('internal').notNull(),
  holdReason: text('hold_reason'),
  cancelReason: text('cancel_reason'),
  feedbackReason: text('feedback_reason'),
  rejectReason: text('reject_reason'),
  clientMassage: text('client_massage'),
  approvalChecklist: jsonb('approval_checklist').$type<string[]>().default(sql`'[]'::jsonb`).notNull(),

  // Assignments (Operational Roles)
  designerId: uuid('designer_id').references(() => profiles.id),
  qcId: uuid('qc_id').references(() => profiles.id),
  accountManagerId: uuid('account_manager_id').references(() => profiles.id),

  // Dates
  autoApproved: boolean('auto_approved').default(false).notNull(),
  submittedToClientAt: timestamp('submitted_to_client_at'),
  rejectedAt: timestamp('rejected_at'), // Set while the case is rejected. Written by the app with new Date()
  // A milled case reached the lab: its chat closes some time later (chat-rules.ts). Written by the app with
  // new Date(). deliveredTime below is the lab's approval
  deliveredAt: timestamp('delivered_at'),

  startTime: timestamp('start_time'),
  deliveredTime: timestamp('delivered_time'),
  tat: integer('tat'), // Turn Around Time in minutes (deliveredTime - startTime)
  dueDate: timestamp('due_date'),
  timeline: jsonb('timeline').$type<CaseTimelineEvent[]>().default(sql`'[]'::jsonb`).notNull(),
  // Bulk-download tracking cache (source of truth: case_bulk_downloads). NULL = never downloaded.
  // client_output_downloaded_at is lab-visible; internal_files_downloaded_at is staff-only and must be
  // stripped from every lab-role response.
  clientOutputDownloadedAt: timestamp('client_output_downloaded_at'),
  internalFilesDownloadedAt: timestamp('internal_files_downloaded_at'),
  outputFile: text('output_file'),
  previewFile: text('preview_file'),
  outputNote: text('output_note'),
  preferredTeethLibrary: varchar('preferred_teeth_library', { length: 50 }).default('default').notNull(),
  teethLibraryFileUrl: text('teeth_library_file_url'),
  teethLibraryFileName: varchar('teeth_library_file_name', { length: 255 }),
  // Share of the price to bill: null = the normal rule, 0 = free remake or cancelled without charge
  chargePercent: smallint('charge_percent'),
  remakeOfId: uuid('remake_of_id').references((): AnyPgColumn => cases.id, { onDelete: 'set null' }),
  remakeReason: text('remake_reason'),
  neededBy: date('needed_by'), // the lab's wish; dueDate is what we expect
  shipTo: jsonb('ship_to').$type<ShipTo>(), // null = the address in the lab's profile
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
}, (table) => ({
  clientIdCreatedAtIdx: index('cases_client_id_created_at_idx').on(table.clientId, table.createdAt),
  createdAtIdx: index('cases_created_at_idx').on(table.createdAt),
  createdAtIdIdx: index('cases_created_at_id_idx').on(table.createdAt.desc(), table.id.desc()),
  clientIdCreatedAtIdIdx: index('cases_client_id_created_at_id_idx').on(table.clientId, table.createdAt.desc(), table.id.desc()),
  updatedAtIdx: index('cases_updated_at_idx').on(table.updatedAt),
  designerIdIdx: index('cases_designer_id_idx').on(table.designerId),
  qcIdIdx: index('cases_qc_id_idx').on(table.qcId),
  // File ownership lookups by exact URL (lib/storage-access.ts, migration 0060)
  outputFileHashIdx: index('cases_output_file_hash_idx').using('hash', table.outputFile),
  previewFileHashIdx: index('cases_preview_file_hash_idx').using('hash', table.previewFile),
  teethLibraryFileUrlHashIdx: index('cases_teeth_library_file_url_hash_idx').using('hash', table.teethLibraryFileUrl),
}))

export const caseMessages = pgTable('case_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseId: uuid('case_id').references(() => cases.id).notNull(),
  senderId: uuid('sender_id').references(() => profiles.id).notNull(),
  message: text('message').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
})

export const caseFiles = pgTable('case_files', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseId: uuid('case_id').references(() => cases.id),
  uploadedBy: uuid('uploaded_by').references(() => profiles.id).notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  fileUrl: text('file_url').notNull(),
  note: text('note'),
  fileType: varchar('file_type', { length: 100 }),
  // bigint: file_size can exceed the 2.14GB int4 max for multi-GB uploads
  fileSize: bigint('file_size', { mode: 'number' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  caseIdIdx: index('case_files_case_id_idx').on(table.caseId),
  fileUrlHashIdx: index('case_files_file_url_hash_idx').using('hash', table.fileUrl), // migration 0060
  caseIdCreatedAtIdx: index('case_files_case_id_created_at_idx').on(table.caseId, table.createdAt),
  // Backs the case-list Universal Search's `lower(file_name) LIKE '%term%'`
  // full/partial file-name match — see migration 0052. Requires pg_trgm.
  fileNameTrgmIdx: index('case_files_file_name_trgm_idx').using(
    'gin',
    sql`lower(${table.fileName}) gin_trgm_ops`,
  ),
}))

// Separate from `caseFiles` on purpose: caseFiles backs the client-facing "Case Files"
// (input scans) list, while preview files are design deliverables — mixing them in would
// wrongly surface previews there (see bulk/confirm/route.ts).
export const casePreviewFiles = pgTable('case_preview_files', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseId: uuid('case_id').references(() => cases.id).notNull(),
  uploadedBy: uuid('uploaded_by').references(() => profiles.id).notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  fileUrl: text('file_url').notNull(),
  fileType: varchar('file_type', { length: 100 }),
  fileSize: bigint('file_size', { mode: 'number' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  caseIdIdx: index('case_preview_files_case_id_idx').on(table.caseId),
  fileUrlHashIdx: index('case_preview_files_file_url_hash_idx').using('hash', table.fileUrl), // migration 0060
}))

// Reference images uploaded by the client/lab at case-creation time (up to
// 5, optional — case-modification-plan.md §2). Kept as its own table, not
// reusing case_files, so reference images never leak into the client-facing
// "Case Files" (input scans) list or the file-name duplicate-detection check
// in POST /api/cases — same reasoning as casePreviewFiles above.
export const caseReferenceFiles = pgTable('case_reference_files', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseId: uuid('case_id').references(() => cases.id).notNull(),
  uploadedBy: uuid('uploaded_by').references(() => profiles.id).notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  fileUrl: text('file_url').notNull(),
  fileType: varchar('file_type', { length: 100 }),
  fileSize: bigint('file_size', { mode: 'number' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  caseIdIdx: index('case_reference_files_case_id_idx').on(table.caseId),
  fileUrlHashIdx: index('case_reference_files_file_url_hash_idx').using('hash', table.fileUrl), // migration 0060
}))

// Images explaining why a case was put on hold (hold_images-plan.md). Its own
// table for the same reason as casePreviewFiles/caseReferenceFiles above — kept
// out of case_files so these never leak into the client-facing "Case Files"
// list or its duplicate-detection check. Flat/unscoped by hold event on purpose:
// mirrors how cases.holdReason itself accumulates text across repeat holds
// rather than resetting — see hold_images-plan.md §4.4 for the trade-off.
export const caseHoldFiles = pgTable('case_hold_files', {
  id: uuid('id').primaryKey().defaultRandom(),
  caseId: uuid('case_id').references(() => cases.id).notNull(),
  uploadedBy: uuid('uploaded_by').references(() => profiles.id).notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  fileUrl: text('file_url').notNull(),
  fileType: varchar('file_type', { length: 100 }),
  fileSize: bigint('file_size', { mode: 'number' }),
  createdAt: timestamp('created_at').defaultNow().notNull(),
}, (table) => ({
  caseIdIdx: index('case_hold_files_case_id_idx').on(table.caseId),
  fileUrlHashIdx: index('case_hold_files_file_url_hash_idx').using('hash', table.fileUrl), // migration 0060
}))

export type Case = typeof cases.$inferSelect
export type NewCase = typeof cases.$inferInsert
export type CaseMessage = typeof caseMessages.$inferSelect
export type NewCaseMessage = typeof caseMessages.$inferInsert
export type CaseFile = typeof caseFiles.$inferSelect
export type NewCaseFile = typeof caseFiles.$inferInsert
export type CasePreviewFile = typeof casePreviewFiles.$inferSelect
export type NewCasePreviewFile = typeof casePreviewFiles.$inferInsert
export type CaseReferenceFile = typeof caseReferenceFiles.$inferSelect
export type NewCaseReferenceFile = typeof caseReferenceFiles.$inferInsert
export type CaseHoldFile = typeof caseHoldFiles.$inferSelect
export type NewCaseHoldFile = typeof caseHoldFiles.$inferInsert

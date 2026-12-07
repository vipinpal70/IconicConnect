/**
 * Who may use which stored file. Pure rules, no database: see lib/storage-access.ts for the lookups.
 *
 * Objects are stored as `<folder>/<name>`. A folder must belong to exactly one lab and never depend on
 * something its users can edit. A contact name, for example, could be changed to another lab's name.
 */

/** Folders the system itself uses. Never served or accepted through case files, whoever asks. */
// 'milling-center-docs' holds milling centre contracts: only the admin contract route serves them.
export const SYSTEM_FOLDERS = ['db-backups', 'bulk-staging', 'support', 'milling-center-docs'] as const

/** 'client' was once shared by every lab without a name, so no lab can own it. */
const RESERVED_LAB_NAMES: readonly string[] = [...SYSTEM_FOLDERS, 'client']
const ID_FOLDER = /^lab-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_KEY_LENGTH = 1024

/**
 * Can this lab name be its folder? Names are unique in the database exactly as stored, so a name with outer
 * spaces is refused: trimmed, it could equal another lab's.
 */
export function isLabFolderName(name: string | null | undefined): name is string {
  if (!name || name !== name.trim()) return false
  if (name === '.' || name === '..' || /[\u0000-\u001f\u007f/\\]/.test(name)) return false
  return !RESERVED_LAB_NAMES.includes(name.toLowerCase()) && !ID_FOLDER.test(name)
}

/** The folder new files go to: the lab's unique name, or a permanent one based on the account id. */
export function storageFolder(owner: { id: string; role: string; labName: string | null }): string {
  return owner.role === 'client' && isLabFolderName(owner.labName) ? owner.labName : `lab-${owner.id}`
}

/** A plain object key, outside the system's folders. */
export function isCaseFileKey(key: string): boolean {
  if (!key || key.length > MAX_KEY_LENGTH || key.startsWith('/')) return false
  if (/[\u0000-\u001f]/.test(key)) return false
  const segments = key.split('/')
  if (segments.length < 2 || segments.some((s) => s === '.' || s === '..')) return false
  return !(SYSTEM_FOLDERS as readonly string[]).includes(segments[0])
}

export type KeyRecord = { clientId: string; kind: string }

/**
 * Records that prove whose file it is. Chat attachments don't: labs could once attach any link, including
 * one to another lab's file.
 */
const isProof = (r: KeyRecord) => r.kind !== 'chat' && r.kind !== 'support'

export function canLabUseKey(input: {
  key: string
  lab: { id: string; role: string; labName: string | null }
  /** Every `files` record for this key, of any lab and kind. */
  records: KeyRecord[]
  /** The key's first folder is the name of another lab. */
  folderIsAnotherLabs: boolean
}): boolean {
  const { key, lab, records, folderIsAnotherLabs } = input
  if (lab.role !== 'client' || !isCaseFileKey(key)) return false
  const proof = records.filter(isProof)
  const folder = storageFolder(lab)

  // Own folder: fine unless the file is on record as somebody else's. No record yet = just uploaded.
  if (key.startsWith(`${folder}/`)) return proof.length === 0 || proof.some((r) => r.clientId === lab.id)

  // Older files of labs that moved to an id folder: only if on record as theirs and nobody else's.
  if (folder !== `lab-${lab.id}` || folderIsAnotherLabs) return false
  return proof.length > 0 && records.every((r) => r.clientId === lab.id)
}

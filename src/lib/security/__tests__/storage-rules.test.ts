import { describe, expect, it } from 'vitest'
import { canLabUseKey, isCaseFileKey, isLabFolderName, storageFolder, type KeyRecord } from '../storage-rules'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const lab = (id: string, labName: string | null) => ({ id, role: 'client', labName })
const can = (who: ReturnType<typeof lab>, key: string, records: KeyRecord[] = [], folderIsAnotherLabs = false) =>
  canLabUseKey({ key, lab: who, records, folderIsAnotherLabs })
const scan = (clientId: string): KeyRecord => ({ clientId, kind: 'scan' })
const chat = (clientId: string): KeyRecord => ({ clientId, kind: 'chat' })

describe('storageFolder', () => {
  it('keeps the folder of labs with a usable name', () => {
    expect(storageFolder(lab(A, 'Smile Lab'))).toBe('Smile Lab')
  })
  it('gives everyone else a folder of their own', () => {
    for (const name of [null, '', '  ', 'Client', 'client', 'db-backups', 'Support', 'milling-center-docs', 'Milling-Center-Docs', 'Smile Lab ', 'Smile Lab/uploads', 'a\\b', '..', `lab-${B}`]) {
      expect(isLabFolderName(name)).toBe(false)
      expect(storageFolder(lab(A, name))).toBe(`lab-${A}`)
    }
    expect(storageFolder(lab(A, null))).not.toBe(storageFolder(lab(B, null)))
  })
  it('ignores a lab name on accounts that are not labs', () => {
    expect(storageFolder({ id: A, role: 'designer', labName: 'Smile Lab' })).toBe(`lab-${A}`)
  })
})

describe('isCaseFileKey', () => {
  it('accepts normal keys, including dots inside names', () => {
    for (const ok of ['Smile Lab/scan..v2.stl', `Smile Lab/uploads/${A}/x.stl`, 'A/B/x.stl']) expect(isCaseFileKey(ok)).toBe(true)
  })
  it('rejects system folders, traversal and malformed keys', () => {
    for (const bad of ['', 'x', '/Lab/x', 'db-backups/d.dump', 'bulk-staging/u/x', 'support/c/t/x', 'milling-center-docs/c/contract.pdf', 'Lab/../Other/x', '../x', './db-backups/x', 'Lab/\u0000x']) {
      expect(isCaseFileKey(bad)).toBe(false)
    }
  })
})

describe('canLabUseKey', () => {
  it('own folder: new uploads and own files, never a file on record as another lab’s', () => {
    expect(can(lab(A, 'Smile Lab'), 'Smile Lab/x.stl')).toBe(true)
    expect(can(lab(A, 'Smile Lab'), 'Smile Lab/x.stl', [scan(A)])).toBe(true)
    expect(can(lab(A, 'Smile Lab'), 'Smile Lab/x.stl', [scan(B)])).toBe(false)
  })
  it('a chat record planted by another lab does not lock the owner out', () => {
    expect(can(lab(A, 'Smile Lab'), 'Smile Lab/x.stl', [chat(B)])).toBe(true)
  })
  it('a named lab never gets outside its folder', () => {
    expect(can(lab(A, 'Smile Lab'), 'Other Lab/x.stl', [scan(A)])).toBe(false)
    expect(can(lab(A, 'Smile'), 'Smile Lab/x.stl')).toBe(false)
  })
  it('a lab name that points inside another lab’s folder gives no access', () => {
    expect(can(lab(A, 'Smile Lab/uploads'), `Smile Lab/uploads/${B}/x.stl`)).toBe(false)
  })
  it('labs without a name: only their own older files in the old shared folder', () => {
    expect(can(lab(A, null), 'Client/x.stl', [scan(A)])).toBe(true)
    expect(can(lab(A, null), 'Client/x.stl', [scan(B)])).toBe(false)
    expect(can(lab(A, null), 'Client/x.stl', [scan(A), scan(B)])).toBe(false)
    expect(can(lab(A, null), 'Client/x.stl')).toBe(false)
  })
  it('chat and support records are no proof of ownership', () => {
    expect(can(lab(A, null), 'Client/x.stl', [chat(A)])).toBe(false)
    expect(can(lab(A, null), 'Client/x.stl', [{ clientId: A, kind: 'support' }])).toBe(false)
  })
  it('a record is not enough inside another named lab’s folder', () => {
    expect(can(lab(A, null), 'Smile Lab/x.stl', [scan(A)], true)).toBe(false)
  })
  it('only labs, and never system folders', () => {
    expect(canLabUseKey({ key: `lab-${A}/x`, lab: { id: A, role: 'subuser', labName: null }, records: [], folderIsAnotherLabs: false })).toBe(false)
    expect(can(lab(A, 'db-backups'), 'db-backups/d.dump', [scan(A)])).toBe(false)
  })
})

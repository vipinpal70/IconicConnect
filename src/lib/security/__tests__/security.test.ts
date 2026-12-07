import { describe, it, expect, vi } from 'vitest'

vi.mock('@/src/lib/r2-objects', () => ({
  keyFromProxyUrl: (url: string) => {
    const q = url.indexOf('?')
    if (q === -1 || !url.slice(0, q).endsWith('/api/cases/files')) return null
    const p = new URLSearchParams(url.slice(q + 1))
    const l = p.get('labName'), f = p.get('fileName')
    return l && f ? `${l}/${f}` : null
  },
}))

import { escapeHtml } from '../html'
import { validatePasswordStrength } from '../password'
import { getClientIp } from '../client-ip'
import { isValidUploadFileName } from '../file-name'
import { isSafeStoredFileUrl } from '../safe-url'

describe('escapeHtml', () => {
  it('neutralises markup', () => {
    expect(escapeHtml('<img src=x onerror="a()">')).toBe('&lt;img src=x onerror=&quot;a()&quot;&gt;')
  })
})

describe('validatePasswordStrength', () => {
  it('rejects short, common and single-class passwords', () => {
    expect(validatePasswordStrength('Ab1!')).toMatch(/at least/)
    expect(validatePasswordStrength('password123')).toBeTruthy()
    expect(validatePasswordStrength('alllowercaseletters')).toMatch(/three/)
  })
  it('accepts a strong one', () => {
    expect(validatePasswordStrength('Correct-Horse-9')).toBeNull()
  })
})

describe('getClientIp', () => {
  it('prefers infrastructure headers and ignores a spoofed first XFF hop', () => {
    expect(getClientIp(new Headers({ 'cf-connecting-ip': '1.1.1.1', 'x-forwarded-for': '9.9.9.9' }))).toBe('1.1.1.1')
    expect(getClientIp(new Headers({ 'x-forwarded-for': '9.9.9.9, 2.2.2.2' }))).toBe('2.2.2.2')
    expect(getClientIp(new Headers())).toBe('unknown')
  })
})

describe('isValidUploadFileName', () => {
  it('allows plain names only', () => {
    expect(isValidUploadFileName('scan 01.stl')).toBe(true)
    for (const bad of ['', '..', 'a/b.stl', 'a\\b.stl', '../x', 'x\u0000.stl']) expect(isValidUploadFileName(bad)).toBe(false)
  })
  it('allows names with parentheses and spaces', () => {
    expect(isValidUploadFileName('brian-gomes-JR05jnQKzv4-unsplash(1).jpg')).toBe(true)
  })
  it('allows only the exact hold-image key shape', () => {
    const id = '3f2b8c1e-7a4d-4e0b-9c55-1d2e3f4a5b6c'
    const u = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
    expect(isValidUploadFileName(`hold-images/${id}/${u}-brian(1).jpg`)).toBe(true)
    for (const bad of [
      `hold-images/${id}/${u}-../x.jpg`,        // traversal inside the name
      `hold-images/${id}/${u}-a/b.jpg`,         // extra segment
      `hold-images/../${u}-x.jpg`,               // not a uuid folder
      `other/${id}/${u}-x.jpg`,                  // other folders stay forbidden
      `hold-images/${id}/x.jpg`,                 // missing uuid prefix
      `/hold-images/${id}/${u}-x.jpg`,           // absolute
      `hold-images/${id}/${u}-x\\y.jpg`,          // backslash
    ]) expect(isValidUploadFileName(bad)).toBe(false)
  })
  it('allows only the exact case-output / case-preview key shape', () => {
    const id = '3f2b8c1e-7a4d-4e0b-9c55-1d2e3f4a5b6c'
    const u = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
    expect(isValidUploadFileName(`case-outputs/${id}/${u}/Smith J (1).zip`)).toBe(true)
    expect(isValidUploadFileName(`case-previews/${id}/${u}/view.html`)).toBe(true)
    for (const bad of [
      `case-outputs/${id}/${u}/..`,              // dot segment as the name
      `case-outputs/${id}/${u}/a/b.zip`,         // extra segment
      `case-outputs/${id}/x.zip`,                // missing upload folder
      `case-scans/${id}/${u}/x.zip`,             // unknown folder
      `case-outputs/../${u}/x.zip`,              // not a uuid folder
      `/case-outputs/${id}/${u}/x.zip`,          // absolute
    ]) expect(isValidUploadFileName(bad)).toBe(false)
  })
})

describe('isSafeStoredFileUrl', () => {
  const ok = '/api/cases/files?labName=Lab%20A&fileName=x.stl'
  it('accepts our proxy URL', () => {
    expect(isSafeStoredFileUrl(ok)).toBe(true)
  })
  it('rejects other sites using our path, system folders and traversal', () => {
    for (const bad of [
      '//evil.example' + ok,
      '/\\evil.example' + ok,
      '/api/cases/files?labName=db-backups&fileName=x.dump',
      '/api/cases/files?labName=support&fileName=a%2Fb.pdf',
      '/api/cases/files?labName=Lab%20A&fileName=..%2FOther%2Fx.stl',
    ]) expect(isSafeStoredFileUrl(bad)).toBe(false)
  })
  it('rejects dangerous or foreign URLs', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>', 'https://evil.example/x', 'http://169.254.169.254/latest', '//evil.example/x', '/etc/passwd', '', null, 42]) {
      expect(isSafeStoredFileUrl(bad)).toBe(false)
    }
  })
})

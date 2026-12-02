import { describe, expect, it } from 'vitest'
import { AUDIT_MAX_PAGE, auditQuery, diffChanges, normalizePage, sanitizeChanges } from '../server/utils/audit'

describe('diffChanges', () => {
  it('只列有變的欄位', () => {
    expect(diffChanges({ quota_usd: 50, name: 'A' }, { quota_usd: 80, name: 'A' }, ['quota_usd', 'name']))
      .toEqual({ quota_usd: [50, 80] })
  })
})

describe('sanitizeChanges', () => {
  it('拿掉金鑰、授權碼、密鑰，保留末四碼', () => {
    expect(sanitizeChanges({
      key: ['', 'sk-ant-xxx'], token: ['', 'tok'], admin_secret: ['', 's'],
      anthropic_key_last4: ['abcd', 'wxyz'], quota_usd: [1, 2],
    })).toEqual({ anthropic_key_last4: ['abcd', 'wxyz'], quota_usd: [1, 2] })
  })
})

describe('auditQuery', () => {
  it('篩選與分頁', () => {
    expect(auditQuery({ module: 'ai', target: 'sit', page: 3 }))
      .toEqual({ filter: { module: 'ai', target: 'sit' }, skip: 100, limit: 50 })
  })
  it('page 小於 1 當成 1', () => {
    expect(auditQuery({ page: 0 }).skip).toBe(0)
  })
})

describe('normalizePage', () => {
  it('不合理的頁碼', () => {
    expect(normalizePage(Infinity)).toBe(1)
    expect(normalizePage(Number.NaN)).toBe(1)
    expect(normalizePage(-5)).toBe(1)
    expect(normalizePage(1.5)).toBe(1)
    expect(normalizePage(undefined)).toBe(1)
  })
  it('超大值取上限', () => {
    expect(normalizePage(1e300)).toBe(AUDIT_MAX_PAGE)
    expect(normalizePage(AUDIT_MAX_PAGE + 1)).toBe(AUDIT_MAX_PAGE)
    expect(normalizePage(AUDIT_MAX_PAGE)).toBe(AUDIT_MAX_PAGE)
  })
  it('auditQuery 使用同一個正規化結果', () => {
    expect(auditQuery({ page: 1e300 }).skip).toBe((AUDIT_MAX_PAGE - 1) * 50)
    expect(auditQuery({ page: Infinity }).skip).toBe(0)
  })
})

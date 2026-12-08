import { describe, expect, it } from 'vitest'
import { decryptSecret, encryptSecret, hashToken, newOpaqueToken, shortCode, stableHash } from '../../layers/dcsn/server/utils/secret'

const k = 'k'.repeat(32)

describe('encryptSecret / decryptSecret', () => {
  it('加解密來回一致', () => {
    expect(decryptSecret(encryptSecret('密碼', k), k)).toBe('密碼')
  })
  it('每次 IV 不同', () => {
    expect(encryptSecret('a', k)).not.toBe(encryptSecret('a', k))
  })
  it('輸出格式為 v1.iv.tag.data', () => {
    expect(encryptSecret('a', k)).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/)
  })
  it('金鑰錯誤、格式錯誤、被竄改都丟 DECRYPT_FAILED', () => {
    expect(() => decryptSecret(encryptSecret('a', k), 'x'.repeat(32))).toThrow('DECRYPT_FAILED')
    expect(() => decryptSecret('v1.bad', k)).toThrow('DECRYPT_FAILED')
    expect(() => decryptSecret('', k)).toThrow('DECRYPT_FAILED')
    const [v, iv, tag, data] = encryptSecret('abc', k).split('.')
    const tampered = Buffer.from(data!, 'base64url')
    tampered[0] = tampered[0]! ^ 1
    expect(() => decryptSecret([v, iv, tag, tampered.toString('base64url')].join('.'), k)).toThrow('DECRYPT_FAILED')
  })
  it('tag 被截短或 IV 長度不對都丟 DECRYPT_FAILED', () => {
    const [v, iv, tag, data] = encryptSecret('abc', k).split('.')
    const shortTag = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url')
    expect(() => decryptSecret([v, iv, shortTag, data].join('.'), k)).toThrow('DECRYPT_FAILED')
    const badIv = Buffer.from(iv!, 'base64url').subarray(0, 8).toString('base64url')
    expect(() => decryptSecret([v, badIv, tag, data].join('.'), k)).toThrow('DECRYPT_FAILED')
  })
})

describe('token 工具', () => {
  it('newOpaqueToken 格式', () => {
    expect(newOpaqueToken('dat')).toMatch(/^dat_[A-Za-z0-9_-]{43}$/)
    expect(newOpaqueToken('drt')).toMatch(/^drt_[A-Za-z0-9_-]{43}$/)
    expect(newOpaqueToken('dcode')).toMatch(/^dcode_[A-Za-z0-9_-]{43}$/)
    expect(newOpaqueToken('dat')).not.toBe(newOpaqueToken('dat'))
  })
  it('hashToken 為 sha256 hex', () => {
    expect(hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
  it('shortCode 只含不易混淆字元', () => {
    expect(shortCode(6)).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/)
    expect(shortCode(200)).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{200}$/)
  })
})

describe('stableHash', () => {
  it('物件鍵順序不影響結果', () => {
    expect(stableHash({ a: 1, b: [2, { c: 3, d: 4 }] })).toBe(stableHash({ b: [2, { d: 4, c: 3 }], a: 1 }))
  })
  it('陣列順序有影響', () => {
    expect(stableHash([1, 2])).not.toBe(stableHash([2, 1]))
  })
})

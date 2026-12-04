import { createHash, createHmac } from 'node:crypto'
import jwt from 'jsonwebtoken'
import { describe, it, expect } from 'vitest'
import {
  hashCode,
  pluginTokenKey,
  signPluginToken,
  verifyPluginTokenString,
} from '~~/layers/tools/server/utils/figmaCapture/pluginToken'

const SECRET = 'test-jwt-secret'

// SSO 的衍生金鑰（CLAUDE.md「Single sign-on」規則 2：HMAC-SHA256(JWT_SECRET, 'studio-core:sso:v1')）。
function ssoTokenKey(jwtSecret: string): string {
  return createHmac('sha256', jwtSecret).update('studio-core:sso:v1').digest('hex')
}

describe('pluginTokenKey', () => {
  it('是 HMAC-SHA256(secret, es-console:figma-plugin:v1) 的 hex', () => {
    const expected = createHmac('sha256', 's').update('es-console:figma-plugin:v1').digest('hex')
    expect(pluginTokenKey('s')).toBe(expected)
  })
  it('studio-core 簽的舊外掛 token 驗不過（換網域要重新連結）', () => {
    const scKey = createHmac('sha256', SECRET).update('studio-core:figma-plugin:v1').digest('hex')
    const old = jwt.sign({ tid: 'tid-1', sub: 'user-1', typ: 'figma-plugin' }, scKey, { algorithm: 'HS256' })
    expect(verifyPluginTokenString(old, SECRET)).toBeNull()
  })
  it('和 SSO 金鑰、原始 secret 都不同', () => {
    expect(pluginTokenKey('s')).not.toBe(ssoTokenKey('s'))
    expect(pluginTokenKey('s')).not.toBe('s')
  })
})

describe('signPluginToken / verifyPluginTokenString', () => {
  it('簽出來的 token 驗得回 tokenId / userId', () => {
    const token = signPluginToken('tid-1', 'user-1', SECRET)
    expect(verifyPluginTokenString(token, SECRET)).toEqual({ tokenId: 'tid-1', userId: 'user-1' })
  })

  it('payload 是 { tid, sub, typ: figma-plugin }，HS256、無過期', () => {
    const token = signPluginToken('tid-1', 'user-1', SECRET)
    const header = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString())
    const payload = jwt.decode(token) as Record<string, unknown>
    expect(header.alg).toBe('HS256')
    expect(payload).toMatchObject({ tid: 'tid-1', sub: 'user-1', typ: 'figma-plugin' })
    expect(payload.exp).toBeUndefined()
  })

  it('用 JWT_SECRET 本身簽的 token（模擬 session JWT）→ null', () => {
    const forged = jwt.sign({ tid: 'tid-1', sub: 'user-1', typ: 'figma-plugin' }, SECRET, { algorithm: 'HS256' })
    expect(verifyPluginTokenString(forged, SECRET)).toBeNull()
    const session = jwt.sign({ userId: 'user-1' }, SECRET, { expiresIn: '1h' })
    expect(verifyPluginTokenString(session, SECRET)).toBeNull()
  })

  it('用 SSO 金鑰簽的 token → null', () => {
    const forged = jwt.sign({ tid: 'tid-1', sub: 'user-1', typ: 'figma-plugin' }, ssoTokenKey(SECRET), { algorithm: 'HS256' })
    expect(verifyPluginTokenString(forged, SECRET)).toBeNull()
  })

  it("typ 不是 figma-plugin（例如 'access'）→ null", () => {
    const key = pluginTokenKey(SECRET)
    const access = jwt.sign({ tid: 'tid-1', sub: 'user-1', typ: 'access' }, key, { algorithm: 'HS256' })
    expect(verifyPluginTokenString(access, SECRET)).toBeNull()
    const noTyp = jwt.sign({ tid: 'tid-1', sub: 'user-1' }, key, { algorithm: 'HS256' })
    expect(verifyPluginTokenString(noTyp, SECRET)).toBeNull()
  })

  it('缺 tid / sub → null', () => {
    const key = pluginTokenKey(SECRET)
    expect(verifyPluginTokenString(jwt.sign({ sub: 'u', typ: 'figma-plugin' }, key), SECRET)).toBeNull()
    expect(verifyPluginTokenString(jwt.sign({ tid: 't', typ: 'figma-plugin' }, key), SECRET)).toBeNull()
  })

  it('alg: none、亂字串、空字串、空 secret → null', () => {
    const none = jwt.sign({ tid: 't', sub: 'u', typ: 'figma-plugin' }, '', { algorithm: 'none' })
    expect(verifyPluginTokenString(none, SECRET)).toBeNull()
    expect(verifyPluginTokenString('garbage', SECRET)).toBeNull()
    expect(verifyPluginTokenString('', SECRET)).toBeNull()
    expect(verifyPluginTokenString(signPluginToken('t', 'u', SECRET), '')).toBeNull()
  })
})

describe('hashCode', () => {
  it('是 sha256 hex，不含明碼', () => {
    expect(hashCode('ABCD2345')).toBe(createHash('sha256').update('ABCD2345').digest('hex'))
    expect(hashCode('ABCD2345')).not.toContain('ABCD2345')
  })
})

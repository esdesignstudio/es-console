// StudioCore 單一登入的純函式部分：設定解析、PKCE、state cookie、授權網址、token／userinfo 交換（用假 fetch）。
import { createHash, createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  SSO_STATE_COOKIE,
  SSO_STATE_TTL_S,
  authorizeUrl,
  createPkcePair,
  exchangeCode,
  newState,
  normalizeIssuer,
  parseUserinfo,
  redirectUriOf,
  signStateCookie,
  ssoConfigOf,
  ssoReady,
  stateMatches,
  truthy,
  verifyStateCookie,
  type SsoClientConfig,
} from '../server/utils/ssoClient'

const SECRET = 'a'.repeat(48)

const config = (over: Partial<SsoClientConfig> = {}): SsoClientConfig => ({
  issuer: 'https://studiocore.example.tw',
  clientId: 'es-console',
  clientSecret: 'secret-0123456789',
  ...over,
})

describe('ssoConfigOf / truthy', () => {
  it('cookie 名稱', () => {
    expect(SSO_STATE_COOKIE).toBe('es_console_sso')
    expect(SSO_STATE_TTL_S).toBe(600)
  })

  it('NUXT_* 來的字串 "false" 算關閉，"true" 算開啟', () => {
    expect(truthy('false')).toBe(false)
    expect(truthy('TRUE')).toBe(true)
    expect(truthy(' true ')).toBe(true)
    expect(truthy('1')).toBe(false)
    expect(truthy(undefined)).toBe(false)
    expect(truthy(true)).toBe(true)
  })

  it('讀出三個鍵，並 trim issuer 的尾斜線', () => {
    expect(ssoConfigOf({ ssoIssuer: 'https://studiocore.example.tw/', ssoClientId: ' es-console ', ssoClientSecret: 'shh' })).toEqual({
      issuer: 'https://studiocore.example.tw',
      clientId: 'es-console',
      clientSecret: 'shh',
    })
  })

  it('issuer 必須是 http(s) 絕對網址，其他一律空字串', () => {
    expect(normalizeIssuer('https://a.test')).toBe('https://a.test')
    expect(normalizeIssuer('http://localhost:9527/')).toBe('http://localhost:9527')
    for (const bad of ['', '   ', 'studiocore.example.tw', 'javascript:alert(1)', 'ftp://a.test', 42, null])
      expect(normalizeIssuer(bad), String(bad)).toBe('')
  })

  it('ssoReady 需要 issuer + clientId + clientSecret 三個都有', () => {
    expect(ssoReady(config())).toBe(true)
    expect(ssoReady(config({ issuer: '' }))).toBe(false)
    expect(ssoReady(config({ clientId: '' }))).toBe(false)
    expect(ssoReady(config({ clientSecret: '' }))).toBe(false)
  })

  it('redirect_uri 由對外網址推出來，而且不會有雙斜線', () => {
    expect(redirectUriOf('https://console.e-s.tw')).toBe('https://console.e-s.tw/auth/sso/callback')
    expect(redirectUriOf('http://localhost:3000/')).toBe('http://localhost:3000/auth/sso/callback')
  })
})

describe('PKCE 與 state', () => {
  it('verifier 是 43 個 base64url 字元，challenge 是它的 S256', () => {
    const { verifier, challenge } = createPkcePair()
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'))
  })

  it('每次產生的 verifier 與 state 都不一樣', () => {
    expect(new Set(Array.from({ length: 20 }, () => createPkcePair().verifier)).size).toBe(20)
    expect(new Set(Array.from({ length: 20 }, () => newState())).size).toBe(20)
  })

  it('state cookie 簽得出來也驗得回來', () => {
    const payload = { st: 'state-1', cv: 'verifier-1', rd: '/ai/sites', ru: 'https://c.test/auth/sso/callback' }
    expect(verifyStateCookie(signStateCookie(payload, SECRET), SECRET)).toEqual(payload)
  })

  it('改過、別的金鑰簽的、過期的、不是字串的 cookie 都是 null', () => {
    const token = signStateCookie({ st: 's', cv: 'v', rd: '/', ru: 'u' }, SECRET)
    const [body, sig] = token.split('.')
    expect(verifyStateCookie(`${token}x`, SECRET)).toBeNull()
    expect(verifyStateCookie(`${body}x.${sig}`, SECRET)).toBeNull()
    expect(verifyStateCookie(token, 'b'.repeat(48))).toBeNull()
    expect(verifyStateCookie(token, SECRET, Date.now() + (SSO_STATE_TTL_S + 5) * 1000)).toBeNull()
    expect(verifyStateCookie(undefined, SECRET)).toBeNull()
    expect(verifyStateCookie('', SECRET)).toBeNull()
    expect(verifyStateCookie('abc', SECRET)).toBeNull()
    expect(verifyStateCookie(token, '')).toBeNull()
  })

  it('缺欄位的 payload 不算有效（簽章對但內容不完整）', () => {
    const body = Buffer.from(JSON.stringify({ st: 's', rd: '/', ru: 'u', exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url')
    const sig = createHmac('sha256', SECRET).update(body).digest('base64url')
    expect(verifyStateCookie(`${body}.${sig}`, SECRET)).toBeNull()
  })

  it('stateMatches 只在完全相同時為真', () => {
    expect(stateMatches('abc', 'abc')).toBe(true)
    expect(stateMatches('abc', 'abd')).toBe(false)
    expect(stateMatches('abc', 'ab')).toBe(false)
    expect(stateMatches('abc', undefined)).toBe(false)
    expect(stateMatches('abc', ['abc'])).toBe(false)
    expect(stateMatches('', '')).toBe(false)
  })
})

describe('authorizeUrl', () => {
  it('帶齊 OAuth + PKCE 參數，不帶 nonce 也不帶 secret', () => {
    const url = new URL(authorizeUrl(config(), { state: 'st-1', challenge: 'ch-1', redirectUri: 'https://console.e-s.tw/auth/sso/callback' }))
    expect(url.origin + url.pathname).toBe('https://studiocore.example.tw/sso/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'es-console',
      redirect_uri: 'https://console.e-s.tw/auth/sso/callback',
      scope: 'openid profile email',
      state: 'st-1',
      code_challenge: 'ch-1',
      code_challenge_method: 'S256',
    })
    expect(url.search).not.toContain('secret')
  })
})

describe('parseUserinfo', () => {
  it('sub 是必要的；name 缺了就退回 preferred_username', () => {
    expect(parseUserinfo({ sub: 'u1', name: '小明' })).toEqual({ sub: 'u1', name: '小明' })
    expect(parseUserinfo({ sub: 'u1', preferred_username: 'les' })).toEqual({ sub: 'u1', name: 'les' })
    expect(parseUserinfo({ sub: 'u1' })).toEqual({ sub: 'u1', name: null })
    for (const bad of [null, undefined, 'x', 42, {}, { sub: '' }, { sub: 7 }])
      expect(parseUserinfo(bad), JSON.stringify(bad)).toBeNull()
  })

  it('只帶出 sub 與 name（不帶 email、role）', () => {
    const parsed = parseUserinfo({ sub: 'u1', email: 'a@b.tw', name: 'A', role: 'admin' })
    expect(parsed).toEqual({ sub: 'u1', name: 'A' })
  })
})

describe('exchangeCode', () => {
  function stub(responses: { status: number; body: unknown }[]) {
    const calls: { url: string; init: RequestInit }[] = []
    const impl = vi.fn(async (url: unknown, init: unknown) => {
      calls.push({ url: String(url), init: (init ?? {}) as RequestInit })
      const next = responses.shift() ?? { status: 500, body: {} }
      return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'content-type': 'application/json' } })
    })
    return { calls, impl: impl as unknown as typeof fetch }
  }

  const args = { code: 'code-1', verifier: 'v'.repeat(43), redirectUri: 'https://console.e-s.tw/auth/sso/callback' }

  it('happy path：token 用 Basic 認證 + 表單，userinfo 用 Bearer', async () => {
    const { calls, impl } = stub([
      { status: 200, body: { access_token: 'at-1', token_type: 'Bearer', expires_in: 300 } },
      { status: 200, body: { sub: 'u1', name: 'Eason', email: 'e@es.tw' } },
    ])
    expect(await exchangeCode(config(), { ...args, fetchImpl: impl })).toEqual({ ok: true, user: { sub: 'u1', name: 'Eason' } })

    expect(calls[0]!.url).toBe('https://studiocore.example.tw/api/sso/token')
    const tokenHeaders = calls[0]!.init.headers as Record<string, string>
    expect(tokenHeaders.authorization).toBe(`Basic ${Buffer.from('es-console:secret-0123456789').toString('base64')}`)
    expect(tokenHeaders['content-type']).toBe('application/x-www-form-urlencoded')
    expect(Object.fromEntries(new URLSearchParams(String(calls[0]!.init.body)))).toEqual({
      grant_type: 'authorization_code',
      code: 'code-1',
      redirect_uri: args.redirectUri,
      client_id: 'es-console',
      code_verifier: args.verifier,
    })
    expect(calls[0]!.init.redirect).toBe('error')
    expect(calls[1]!.url).toBe('https://studiocore.example.tw/api/sso/userinfo')
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe('Bearer at-1')
  })

  it('token 4xx、沒有 access_token、userinfo 失敗、userinfo 沒 sub 都是 ok: false', async () => {
    const cases: { label: string; responses: { status: number; body: unknown }[] }[] = [
      { label: 'token 400', responses: [{ status: 400, body: { error: 'invalid_grant' } }] },
      { label: '沒有 access_token', responses: [{ status: 200, body: { token_type: 'Bearer' } }] },
      { label: 'userinfo 401', responses: [{ status: 200, body: { access_token: 'at' } }, { status: 401, body: {} }] },
      { label: 'userinfo 沒 sub', responses: [{ status: 200, body: { access_token: 'at' } }, { status: 200, body: { name: 'x' } }] },
    ]
    for (const { label, responses } of cases) {
      const { impl } = stub(responses)
      expect((await exchangeCode(config(), { ...args, fetchImpl: impl })).ok, label).toBe(false)
    }
  })

  it('網路錯誤不會往外丟，失敗原因不含 token 或授權碼', async () => {
    const impl = (async () => { throw new Error('ECONNREFUSED') }) as unknown as typeof fetch
    const result = await exchangeCode(config(), { ...args, fetchImpl: impl })
    expect(result).toEqual({ ok: false, reason: 'token 請求失敗：ECONNREFUSED' })
  })
})

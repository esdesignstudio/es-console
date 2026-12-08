import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { bearerChallenge, verifyBearer } from '../../layers/dcsn/server/utils/oauth/bearer'
import { isAllowedRedirectUri, registerClient } from '../../layers/dcsn/server/utils/oauth/clients'
import { authServerMetadata, resourceMetadata } from '../../layers/dcsn/server/utils/oauth/metadata'
import { createAuthCode, exchangeToken, GRANT_MAX_AGE_MS, newGrantId, oauthErrorStatus, type OAuthError, type TokenResponse } from '../../layers/dcsn/server/utils/oauth/token'
import { memOauthRepo } from './memRepo'

const ORIGIN = 'https://console.example.com'
const REDIRECT = 'http://127.0.0.1:33418/cb'
const VERIFIER = 'v'.repeat(50)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')
const NOW = new Date('2026-12-08T00:00:00Z')
const later = (ms: number) => new Date(NOW.getTime() + ms)

async function setup(opts: { insertDelay?: boolean } = {}) {
  const repo = memOauthRepo(opts)
  const reg = await registerClient(repo.clients, { client_name: 'Claude', redirect_uris: [REDIRECT] })
  if ('error' in reg) throw new Error('register failed')
  const code = await createAuthCode(repo, {
    clientId: reg.client_id, redirectUri: REDIRECT, codeChallenge: CHALLENGE, resource: `${ORIGIN}/mcp`,
    sub: 'u1', name: 'Les', grantId: newGrantId(), now: NOW,
  })
  const form = (over: Record<string, string | undefined> = {}) => ({
    grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER, ...over,
  })
  const exchange = (f: Record<string, string | undefined>, now = NOW) => exchangeToken(repo, f, now, ORIGIN)
  return { repo, reg, code, form, exchange }
}

const isTokens = (r: TokenResponse | OAuthError): r is TokenResponse => !('error' in r)

describe('metadata', () => {
  it('欄位與網址正確', () => {
    expect(resourceMetadata(ORIGIN)).toEqual({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN], bearer_methods_supported: ['header'] })
    expect(authServerMetadata(ORIGIN)).toEqual({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    })
    expect(bearerChallenge(ORIGIN)).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`)
  })
})

describe('registerClient', () => {
  it('http://evil.com 回呼 → invalid_redirect_uri；http://127.0.0.1:33418/cb 可以', async () => {
    const repo = memOauthRepo()
    expect(await registerClient(repo.clients, { redirect_uris: ['http://evil.com/cb'] })).toMatchObject({ error: 'invalid_redirect_uri' })
    const ok = await registerClient(repo.clients, { client_name: 'x', redirect_uris: [REDIRECT, 'https://claude.ai/api/mcp/auth_callback', 'http://localhost:3000/cb'] })
    expect(ok).toMatchObject({ token_endpoint_auth_method: 'none', redirect_uris: expect.any(Array), grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] })
    expect(repo.clientRows).toHaveLength(1)
  })
  it('網址片段、反斜線、未正規化的 redirect_uri 都拒絕', async () => {
    const repo = memOauthRepo()
    for (const bad of ['https://claude.ai/cb#', 'https://claude.ai/cb#frag', 'http://localhost\\@evil.com/', 'https://claude.ai', 'HTTPS://CLAUDE.AI/cb', 'https://claude.ai/a/../cb'])
      expect(await registerClient(repo.clients, { redirect_uris: [bad] }), bad).toMatchObject({ error: 'invalid_redirect_uri' })
    expect(repo.clientRows).toHaveLength(0)
  })
  it('redirect_uri 白名單：claude.ai、claude.com 的 /api/mcp/auth_callback（https、預設埠）與本機回環位址（任意埠、可帶 query）可以', async () => {
    const repo = memOauthRepo()
    for (const good of [
      'https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback',
      'http://localhost:33418/callback', 'https://localhost/cb', 'http://127.0.0.1:8080/cb', 'https://127.0.0.1:9/cb',
      'http://[::1]:5555/callback', 'http://localhost/cb', 'http://127.0.0.1:33418/cb?a=1',
    ]) {
      expect(isAllowedRedirectUri(good), good).toBe(true)
      expect(await registerClient(repo.clients, { redirect_uris: [good] }), good).toMatchObject({ redirect_uris: [good] })
    }
  })
  it('redirect_uri 白名單以外一律 invalid_redirect_uri（含各種繞過寫法）', async () => {
    const repo = memOauthRepo()
    for (const bad of [
      'https://attacker.example/cb',
      'https://claude.ai.evil.com/cb', // 白名單當前綴
      'https://evilclaude.ai/cb', // 白名單當後綴
      'https://api.claude.ai/cb', 'https://www.claude.com/cb', // 子網域也不收
      'https://claude.ai@evil.com/cb', // userinfo 夾帶
      'https://evil.com@claude.ai/cb', // userinfo 在白名單主機前
      'https://Claude.AI/api/mcp/auth_callback', // 大小寫（未正規化）
      'https://claude.ai:8443/api/mcp/auth_callback', // 非預設埠
      'https://claude.ai:443/api/mcp/auth_callback', // 寫出預設埠（未正規化）
      'http://claude.ai/api/mcp/auth_callback', // claude.ai 只收 https
      'https://claude.ai./cb', // 結尾點
      // claude.ai／claude.com 只收路徑完全等於 /api/mcp/auth_callback、沒有 query
      'https://claude.ai/cb', 'https://claude.com/', 'https://claude.ai/api/mcp/other',
      'https://claude.ai/API/MCP/AUTH_CALLBACK', 'https://claude.ai/api/mcp/Auth_Callback',
      'https://claude.ai/api/mcp/auth_callback/', 'https://claude.ai/api/mcp/auth_callback/../x', 'https://claude.ai/api/mcp/auth_callback/x',
      'https://claude.ai/api/mcp/auth_callback?next=https://evil.example', 'https://claude.ai/api/mcp/auth_callback?',
      'https://claude.ai/api/mcp/auth_callback%2F..%2Fx', 'https://claude.ai//api/mcp/auth_callback',
      'https://claude.ai/redirect?to=https://evil.example/api/mcp/auth_callback',
      'https://localhost.evil.com/cb', 'http://127.0.0.1.nip.io/cb', 'http://0.0.0.0:3000/cb', 'http://10.0.0.1/cb',
      'http://[::ffff:127.0.0.1]/cb', 'http://2130706433/cb',
      'javascript:alert(1)', 'claude://callback', 'ftp://localhost/cb',
    ]) {
      expect(isAllowedRedirectUri(bad), bad).toBe(false)
      expect(await registerClient(repo.clients, { redirect_uris: [bad] }), bad).toMatchObject({ error: 'invalid_redirect_uri' })
    }
    // 只要有一個不在白名單，整筆註冊都拒絕
    expect(await registerClient(repo.clients, { redirect_uris: ['https://claude.ai/api/mcp/auth_callback', 'https://evil.com/cb'] })).toMatchObject({ error: 'invalid_redirect_uri' })
    expect(repo.clientRows).toHaveLength(0)
  })
  it('超過 5 個、0 個、名稱太長、非 none 驗證方式都拒絕', async () => {
    const repo = memOauthRepo()
    const six = Array.from({ length: 6 }, (_, i) => `https://claude.ai/cb${i}`)
    expect(await registerClient(repo.clients, { redirect_uris: six })).toMatchObject({ error: 'invalid_redirect_uri' })
    expect(await registerClient(repo.clients, { redirect_uris: [] })).toMatchObject({ error: 'invalid_redirect_uri' })
    expect(await registerClient(repo.clients, { client_name: 'n'.repeat(101), redirect_uris: [REDIRECT] })).toMatchObject({ error: 'invalid_client_metadata' })
    expect(await registerClient(repo.clients, { redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' })).toMatchObject({ error: 'invalid_client_metadata' })
    expect(await registerClient(repo.clients, 'nope')).toMatchObject({ error: 'invalid_client_metadata' })
    expect(repo.clientRows).toHaveLength(0)
  })
})

describe('exchangeToken：授權碼', () => {
  it('成功：回 access／refresh，DB 只存雜湊', async () => {
    const { repo, form, exchange, code } = await setup()
    const r = await exchange(form())
    expect(isTokens(r)).toBe(true)
    if (!isTokens(r)) return
    expect(r).toMatchObject({ token_type: 'Bearer', expires_in: 3600 })
    expect(r.access_token).toMatch(/^dat_/)
    expect(r.refresh_token).toMatch(/^drt_/)
    const dump = JSON.stringify([repo.codeRows, repo.tokenRows])
    for (const secret of [r.access_token, r.refresh_token, code]) expect(dump).not.toContain(secret)
    const grants = new Set(repo.tokenRows.map(t => t.grantId))
    expect(grants.size).toBe(1)
  })
  it('PKCE 不符 → invalid_grant', async () => {
    const { form, exchange } = await setup()
    expect(await exchange(form({ code_verifier: 'w'.repeat(50) }))).toMatchObject({ error: 'invalid_grant' })
  })
  it('授權碼只能用一次（並行兩次只有一次成功）', async () => {
    const { form, exchange } = await setup()
    const [a, b] = await Promise.all([exchange(form()), exchange(form())])
    expect([a, b].filter(isTokens)).toHaveLength(1)
    expect([a, b].find(x => !isTokens(x))).toMatchObject({ error: 'invalid_grant' })
    expect(await exchange(form())).toMatchObject({ error: 'invalid_grant' })
  })
  it('redirect_uri 不同 → invalid_grant', async () => {
    const { form, exchange } = await setup()
    expect(await exchange(form({ redirect_uri: 'http://127.0.0.1:1/other' }))).toMatchObject({ error: 'invalid_grant' })
  })
  it('過期授權碼 → invalid_grant', async () => {
    const { form, exchange } = await setup()
    expect(await exchange(form(), later(10 * 60_000 + 1))).toMatchObject({ error: 'invalid_grant' })
  })
  it('resource 不是 origin/mcp → invalid_target；未知 client → invalid_client(401)；未知 grant_type', async () => {
    const { form, exchange } = await setup()
    expect(await exchange(form({ resource: 'https://other.example/mcp' }))).toMatchObject({ error: 'invalid_target' })
    const unknown = await exchange(form({ client_id: 'nope' }))
    expect(unknown).toMatchObject({ error: 'invalid_client' })
    expect(oauthErrorStatus(unknown as OAuthError)).toBe(401)
    const g = await exchange({ grant_type: 'password' })
    expect(g).toMatchObject({ error: 'unsupported_grant_type' })
    expect(oauthErrorStatus(g as OAuthError)).toBe(400)
  })
  it('resource 等於 origin/mcp 可以', async () => {
    const { form, exchange } = await setup()
    expect(isTokens(await exchange(form({ resource: `${ORIGIN}/mcp` })))).toBe(true)
  })
})

describe('refresh', () => {
  async function firstTokens() {
    const s = await setup()
    const t = await s.exchange(s.form())
    if (!isTokens(t)) throw new Error('exchange failed')
    return { ...s, t }
  }
  it('換發：新 token 可用，舊 refresh 標記 rotated，期限重算 30 天', async () => {
    const { repo, reg, exchange, t } = await firstTokens()
    const at = later(7 * 24 * 3600_000)
    const r = await exchange({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: reg.client_id }, at)
    expect(isTokens(r)).toBe(true)
    if (!isTokens(r)) return
    expect(r.refresh_token).not.toBe(t.refresh_token)
    expect(await verifyBearer(repo, `Bearer ${r.access_token}`, at)).toMatchObject({ sub: 'u1', name: 'Les' })
    const old = repo.tokenRows.find(x => x.kind === 'refresh' && x.rotatedAt)
    expect(old?.rotatedAt).toEqual(at)
    const fresh = repo.tokenRows.find(x => x.kind === 'refresh' && !x.rotatedAt)
    expect(fresh?.expiresAt).toEqual(new Date(at.getTime() + 30 * 24 * 3600_000))
    expect(new Set(repo.tokenRows.map(x => x.grantId)).size).toBe(1)
  })
  it('舊 refresh token 重用 → invalid_grant 且整條連線撤銷', async () => {
    const { repo, reg, exchange, t } = await firstTokens()
    const form = { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: reg.client_id }
    const r = await exchange(form, later(1000))
    expect(isTokens(r)).toBe(true)
    expect(await exchange(form, later(2000))).toMatchObject({ error: 'invalid_grant' })
    expect(repo.tokenRows.every(x => x.revokedAt)).toBe(true)
    if (isTokens(r)) expect(await verifyBearer(repo, `Bearer ${r.access_token}`, later(3000))).toBeNull()
  })
  it('過期、client 不符、access token 當 refresh 用 → invalid_grant', async () => {
    const { reg, exchange, t } = await firstTokens()
    const base = { grant_type: 'refresh_token', client_id: reg.client_id }
    expect(await exchange({ ...base, refresh_token: t.refresh_token }, later(30 * 24 * 3600_000 + 1))).toMatchObject({ error: 'invalid_grant' })
    expect(await exchange({ ...base, refresh_token: t.refresh_token, client_id: 'other' }, later(1000))).toMatchObject({ error: 'invalid_grant' })
    expect(await exchange({ ...base, refresh_token: t.access_token }, later(1000))).toMatchObject({ error: 'invalid_grant' })
  })
})

describe('grant 絕對壽命（90 天）', () => {
  const DAY = 24 * 3600_000
  const refreshAt = async (s: Awaited<ReturnType<typeof setup>>, rt: string, at: Date) =>
    s.exchange({ grant_type: 'refresh_token', refresh_token: rt, client_id: s.reg.client_id }, at)
  it('常數是 90 天；首次換 token 時記下 grant 到期日，所有 token 都帶同一個到期日', async () => {
    expect(GRANT_MAX_AGE_MS).toBe(90 * DAY)
    const s = await setup()
    const t = await s.exchange(s.form())
    expect(isTokens(t)).toBe(true)
    expect(s.repo.tokenRows.every(x => x.grantExpiresAt?.getTime() === NOW.getTime() + 90 * DAY)).toBe(true)
  })
  it('refresh 換發不延長：每 20 天換一次，到第 90 天後 refresh 失敗、要重新授權', async () => {
    const s = await setup()
    let t = await s.exchange(s.form())
    if (!isTokens(t)) throw new Error('exchange failed')
    for (const d of [20, 40, 60, 80]) {
      const r = await refreshAt(s, t.refresh_token, later(d * DAY))
      if (!isTokens(r)) throw new Error(`refresh failed at day ${d}`)
      t = r
    }
    // 第 80 天換到的 refresh token 期限不能超過 grant 到期日（第 90 天），access token 也一樣
    const live = s.repo.tokenRows.filter(x => !x.rotatedAt && x.kind === 'refresh')
    expect(live[0]!.expiresAt.getTime()).toBe(NOW.getTime() + 90 * DAY)
    expect(await refreshAt(s, t.refresh_token, later(90 * DAY + 1))).toMatchObject({ error: 'invalid_grant' })
    expect(s.repo.tokenRows.every(x => x.grantExpiresAt?.getTime() === NOW.getTime() + 90 * DAY)).toBe(true)
  })
  it('接近到期時換發的 access token 也不會超過 grant 到期日', async () => {
    const s = await setup()
    let t = await s.exchange(s.form())
    if (!isTokens(t)) throw new Error('exchange failed')
    for (const d of [25, 50, 75]) {
      const n = await refreshAt(s, t.refresh_token, later(d * DAY))
      if (!isTokens(n)) throw new Error(`refresh failed at day ${d}`)
      t = n
    }
    const at = later(90 * DAY - 10 * 60_000) // 到期前 10 分鐘
    const r = await refreshAt(s, t.refresh_token, at)
    if (!isTokens(r)) throw new Error('refresh failed')
    expect(r.expires_in).toBe(600)
    expect(await verifyBearer(s.repo, `Bearer ${r.access_token}`, later(90 * DAY + 1))).toBeNull()
  })
})
describe('refresh 並行重用', () => {
  it('同一個 refresh token 並行兩次：整條連線所有 token 都被撤銷，新發的 access 驗不過', async () => {
    const s = await setup({ insertDelay: true })
    const t = await s.exchange(s.form())
    if (!isTokens(t)) throw new Error('exchange failed')
    const form = { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: s.reg.client_id }
    const results = await Promise.all([s.exchange(form, later(1000)), s.exchange(form, later(1000))])
    expect(results.every(r => !isTokens(r))).toBe(true)
    expect(s.repo.tokenRows.length).toBeGreaterThan(2)
    expect(s.repo.tokenRows.every(x => x.revokedAt)).toBe(true)
    expect(await verifyBearer(s.repo, `Bearer ${t.access_token}`, later(2000))).toBeNull()
  })
})

describe('verifyBearer', () => {
  it('過期 → null；撤銷後 → null；refresh token 當 access 用 → null；格式不對 → null', async () => {
    const { repo, form, exchange } = await setup()
    const t = await exchange(form())
    if (!isTokens(t)) throw new Error('exchange failed')
    expect(await verifyBearer(repo, `Bearer ${t.access_token}`, later(1000))).toMatchObject({ sub: 'u1', name: 'Les', grantId: expect.any(String) })
    expect(await verifyBearer(repo, `Bearer ${t.access_token}`, later(3600_000 + 1))).toBeNull()
    expect(await verifyBearer(repo, `Bearer ${t.refresh_token}`, later(1000))).toBeNull()
    expect(await verifyBearer(repo, t.access_token, later(1000))).toBeNull()
    expect(await verifyBearer(repo, undefined, later(1000))).toBeNull()
    await repo.tokens.revokeGrant(repo.tokenRows[0]!.grantId, later(2000))
    expect(await verifyBearer(repo, `Bearer ${t.access_token}`, later(3000))).toBeNull()
  })
})

import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { startAuthorize, consent, getRequestView, listConnections, revokeConnection } from '../../layers/dcsn/server/utils/oauth/authorize'
import { verifyBearer } from '../../layers/dcsn/server/utils/oauth/bearer'
import { registerClient } from '../../layers/dcsn/server/utils/oauth/clients'
import { exchangeToken, type TokenResponse } from '../../layers/dcsn/server/utils/oauth/token'
import type { AuditInput } from '../../server/utils/audit'
import { memOauthRepo } from './memRepo'

const ORIGIN = 'https://console.example.com'
const REDIRECT = 'http://127.0.0.1:33418/cb'
const VERIFIER = 'v'.repeat(50)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')
const NOW = new Date('2026-12-08T00:00:00Z')
const later = (ms: number) => new Date(NOW.getTime() + ms)
const ME = { sub: 'u1', name: 'Les' }

async function setup(uris = [REDIRECT]) {
  const repo = memOauthRepo()
  const reg = await registerClient(repo.clients, { client_name: 'Claude', redirect_uris: uris })
  if ('error' in reg) throw new Error('register failed')
  const audits: AuditInput[] = []
  const audit = { audit: async (a: AuditInput) => { audits.push(a) }, ensureAuditStore: async () => {}, ip: '1.2.3.4' }
  const query = (over: Record<string, unknown> = {}) => ({
    client_id: reg.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', state: 'st 1&x', ...over,
  })
  const start = (over: Record<string, unknown> = {}, now = NOW) => startAuthorize(repo, query(over), now, ORIGIN)
  const reqId = async (over: Record<string, unknown> = {}) => new URL((await start(over)).redirect, ORIGIN).searchParams.get('req')!
  return { repo, reg, audits, audit, query, start, reqId }
}

const loc = (r: { redirect: string }) => new URL(r.redirect, ORIGIN)

describe('startAuthorize', () => {
  it('redirect_uri 不符 → 400 不轉址', async () => {
    const { start } = await setup()
    await expect(start({ redirect_uri: 'http://127.0.0.1:33418/other' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(start({ redirect_uri: undefined, client_id: 'nope' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(start({ client_id: 'nope' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(start({ client_id: ['a', 'b'] })).rejects.toMatchObject({ statusCode: 400 })
  })
  it('state 太長 → invalid_request（先於其他檢查，不回 state）', async () => {
    const { start } = await setup()
    const r = loc(await start({ state: 's'.repeat(1001), response_type: 'token' }))
    expect(r.searchParams.get('error')).toBe('invalid_request')
    expect(r.searchParams.has('state')).toBe(false)
  })
  it('redirect_uri 省略：只有一個註冊值就用它；多個 → 400', async () => {
    const one = await setup()
    expect(loc(await one.start({ redirect_uri: undefined })).pathname).toBe('/dcsn/connect')
    const two = await setup([REDIRECT, 'https://claude.ai/cb'])
    await expect(two.start({ redirect_uri: undefined })).rejects.toMatchObject({ statusCode: 400 })
  })
  it('缺 code_challenge → 轉址帶 error=invalid_request 與 state（編碼正確、保留原有 query）', async () => {
    const { start, repo } = await setup(['https://claude.ai/cb?a=1'])
    const r = loc(await start({ redirect_uri: 'https://claude.ai/cb?a=1', code_challenge: undefined }))
    expect(`${r.origin}${r.pathname}`).toBe('https://claude.ai/cb')
    expect(r.searchParams.get('a')).toBe('1')
    expect(r.searchParams.get('error')).toBe('invalid_request')
    expect(r.searchParams.get('state')).toBe('st 1&x')
    expect(r.search).not.toContain('st 1&x')
    expect(repo.requestRows).toHaveLength(0)
  })
  it('其他參數錯誤：response_type、method、challenge 格式；沒帶 state 就不加', async () => {
    const { start } = await setup()
    for (const over of [{ response_type: 'token' }, { code_challenge_method: 'plain' }, { code_challenge_method: undefined }, { code_challenge: 'short' }]) {
      const r = loc(await start({ ...over, state: undefined }))
      expect(r.searchParams.get('error')).toBe('invalid_request')
      expect(r.searchParams.has('state')).toBe(false)
    }
  })
  it('resource 不是 origin/mcp → invalid_target；等於則存下來', async () => {
    const { start, repo } = await setup()
    expect(loc(await start({ resource: 'https://other.example/mcp' })).searchParams.get('error')).toBe('invalid_target')
    expect(loc(await start({ resource: `${ORIGIN}/mcp` })).pathname).toBe('/dcsn/connect')
    expect(repo.requestRows[0]).toMatchObject({ resource: `${ORIGIN}/mcp`, state: 'st 1&x', codeChallenge: CHALLENGE })
  })
  it('成功 → 存請求（10 分鐘）並導到 /dcsn/connect?req=', async () => {
    const { start, repo } = await setup()
    const r = loc(await start())
    expect(r.pathname).toBe('/dcsn/connect')
    const id = r.searchParams.get('req')!
    expect(id.length).toBeGreaterThanOrEqual(20)
    expect(repo.requestRows).toHaveLength(1)
    expect(repo.requestRows[0]).toMatchObject({ requestId: id, redirectUri: REDIRECT, expiresAt: later(10 * 60_000) })
  })
})

describe('getRequestView', () => {
  it('只回 clientName、name、expiresAt；不存在或過期 404', async () => {
    const { repo, reqId } = await setup()
    const id = await reqId()
    const v = await getRequestView(repo, id, 'Les', NOW)
    expect(v).toEqual({ clientName: 'Claude', name: 'Les', expiresAt: later(10 * 60_000).toISOString(), redirectHost: '127.0.0.1' })
    expect(JSON.stringify(v)).not.toContain(CHALLENGE)
    await expect(getRequestView(repo, id, 'Les', later(10 * 60_000 + 1))).rejects.toMatchObject({ statusCode: 404 })
    await expect(getRequestView(repo, 'nope', 'Les', NOW)).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('consent', () => {
  it('同意 → 授權碼綁定 sub；用該碼換的 token verifyBearer 得到同一 sub；請求刪除並記 audit', async () => {
    const { repo, reg, reqId, audit, audits } = await setup()
    const id = await reqId()
    const { redirectTo } = await consent(repo, ME, { req: id, approve: true }, NOW, audit)
    const u = new URL(redirectTo)
    expect(`${u.origin}${u.pathname}`).toBe(REDIRECT)
    expect(u.searchParams.get('state')).toBe('st 1&x')
    const code = u.searchParams.get('code')!
    expect(code).toMatch(/^dcode_/)
    expect(repo.requestRows).toHaveLength(0)
    expect(repo.codeRows[0]).toMatchObject({ sub: 'u1', name: 'Les', clientId: reg.client_id, codeChallenge: CHALLENGE })
    const t = await exchangeToken(repo, { grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER }, NOW, ORIGIN) as TokenResponse
    expect(await verifyBearer(repo, `Bearer ${t.access_token}`, NOW)).toMatchObject({ sub: 'u1', name: 'Les' })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ action: 'dcsn.oauth.connect', module: 'dcsn', result: 'ok', actor: ME, ip: '1.2.3.4' })
    expect(JSON.stringify(audits)).not.toContain(code)
    // 只能用一次
    await expect(consent(repo, ME, { req: id, approve: true }, NOW, audit)).rejects.toMatchObject({ statusCode: 404 })
  })
  it('授權碼綁的是按下同意的人，不是開啟授權的人', async () => {
    const { repo, reqId, audit } = await setup()
    const id = await reqId()
    await consent(repo, { sub: 'u2', name: 'Amy' }, { req: id, approve: true }, NOW, audit)
    expect(repo.codeRows[0]).toMatchObject({ sub: 'u2', name: 'Amy' })
  })
  it('拒絕 → access_denied（帶 state），請求刪除、不發碼、不記 connect', async () => {
    const { repo, reqId, audit, audits } = await setup()
    const id = await reqId()
    const u = new URL((await consent(repo, ME, { req: id, approve: false }, NOW, audit)).redirectTo)
    expect(u.searchParams.get('error')).toBe('access_denied')
    expect(u.searchParams.get('state')).toBe('st 1&x')
    expect(repo.codeRows).toHaveLength(0)
    expect(repo.requestRows).toHaveLength(0)
    expect(audits).toHaveLength(0)
  })
  it('請求不存在或過期 → 404', async () => {
    const { repo, reqId, audit } = await setup()
    const id = await reqId()
    await expect(consent(repo, ME, { req: 'nope', approve: true }, NOW, audit)).rejects.toMatchObject({ statusCode: 404 })
    await expect(consent(repo, ME, { req: id, approve: true }, later(10 * 60_000 + 1), audit)).rejects.toMatchObject({ statusCode: 404 })
    expect(repo.codeRows).toHaveLength(0)
  })
  it('操作紀錄不可寫 → 503，請求保留、不發碼', async () => {
    const { repo, reqId, audit } = await setup()
    const id = await reqId()
    const down = { ...audit, ensureAuditStore: async () => { throw new Error('db') } }
    await expect(consent(repo, ME, { req: id, approve: true }, NOW, down)).rejects.toMatchObject({ statusCode: 503 })
    expect(repo.requestRows).toHaveLength(1)
    expect(repo.codeRows).toHaveLength(0)
  })
  it('並行同意同一個請求只有一次成功', async () => {
    const { repo, reqId, audit } = await setup()
    const id = await reqId()
    const rs = await Promise.allSettled([consent(repo, ME, { req: id, approve: true }, NOW, audit), consent(repo, ME, { req: id, approve: true }, NOW, audit)])
    expect(rs.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(repo.codeRows).toHaveLength(1)
  })
})

describe('我的連線', () => {
  async function connect(s: Awaited<ReturnType<typeof setup>>, user = ME, at = NOW) {
    const id = await s.reqId()
    const { redirectTo } = await consent(s.repo, user, { req: id, approve: true }, at, s.audit)
    const code = new URL(redirectTo).searchParams.get('code')!
    return await exchangeToken(s.repo, { grant_type: 'authorization_code', code, client_id: s.reg.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER }, at, ORIGIN) as TokenResponse
  }
  it('依 grantId 分組、只列本人；createdAt 最早、lastUsedAt 最晚、帶 clientName', async () => {
    const s = await setup()
    const t1 = await connect(s)
    await connect(s, { sub: 'u2', name: 'Amy' })
    await verifyBearer(s.repo, `Bearer ${t1.access_token}`, later(5000))
    const list = await listConnections(s.repo, 'u1', later(10_000))
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ clientName: 'Claude', createdAt: s.repo.tokenRows.filter(t => t.sub === 'u1').map(t => t.createdAt).sort((a, b) => +a - +b)[0]!.toISOString(), lastUsedAt: later(5000).toISOString() })
    expect(list[0]!.grantId).toBe(s.repo.tokenRows[0]!.grantId)
    expect(await listConnections(s.repo, 'u2', NOW)).toHaveLength(1)
  })
  it('從未使用 → lastUsedAt 為 null；撤銷與整組過期的不列出', async () => {
    const s = await setup()
    await connect(s)
    expect((await listConnections(s.repo, 'u1', NOW))[0]!.lastUsedAt).toBeNull()
    expect(await listConnections(s.repo, 'u1', later(31 * 24 * 3600_000))).toHaveLength(0)
    await revokeConnection(s.repo, ME, s.repo.tokenRows[0]!.grantId, NOW, s.audit)
    expect(await listConnections(s.repo, 'u1', NOW)).toHaveLength(0)
  })
  it('撤銷別人的連線 → 404；撤銷自己的 → 該組 access token verifyBearer 變 null 並記 audit', async () => {
    const s = await setup()
    const t = await connect(s)
    const grantId = s.repo.tokenRows[0]!.grantId
    await expect(revokeConnection(s.repo, { sub: 'u2', name: 'Amy' }, grantId, NOW, s.audit)).rejects.toMatchObject({ statusCode: 404 })
    await expect(revokeConnection(s.repo, ME, 'nope', NOW, s.audit)).rejects.toMatchObject({ statusCode: 404 })
    expect(await verifyBearer(s.repo, `Bearer ${t.access_token}`, NOW)).not.toBeNull()
    const before = s.audits.length
    await revokeConnection(s.repo, ME, grantId, NOW, s.audit)
    expect(await verifyBearer(s.repo, `Bearer ${t.access_token}`, NOW)).toBeNull()
    expect(s.audits.slice(before)).toMatchObject([{ action: 'dcsn.oauth.revoke', result: 'ok', actor: ME }])
  })
})

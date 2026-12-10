// 「所有連線」API：NUXT_DCSN_ADMIN_SUBS 名單內的人才能列出與撤銷。
import { createHash } from 'node:crypto'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeEvent, stubNitroGlobals } from '../figma-capture/nitroGlobals'
import { isDcsnAdminSub, parseDcsnAdminSubs } from '../../layers/dcsn/server/utils/dcsnAdmin'
import { verifyBearer } from '../../layers/dcsn/server/utils/oauth/bearer'
import { registerClient } from '../../layers/dcsn/server/utils/oauth/clients'
import { createAuthCode, exchangeToken, newGrantId, type TokenResponse } from '../../layers/dcsn/server/utils/oauth/token'
import type { AuditInput } from '../../server/utils/audit'
import { memOauthRepo } from './memRepo'

const ORIGIN = 'https://console.example.com'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
const VERIFIER = 'v'.repeat(50)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')

let repo = memOauthRepo()
const audits: AuditInput[] = []
let user: { sub: string, name: string, loginAt: number } | null = null
let cfg: { config: Record<string, unknown> }
let list: (e: any) => Promise<any>
let revoke: (e: any) => Promise<any>
let me: (e: any) => Promise<any>

beforeAll(async () => {
  vi.doMock('../../layers/dcsn/server/utils/deps', () => ({
    mongoOauthRepo: () => repo,
    oauthAuditOf: () => ({ audit: async (a: AuditInput) => { audits.push(a) }, ensureAuditStore: async () => {}, ip: '1.1.1.1' }),
  }))
  cfg = stubNitroGlobals({})
  vi.stubGlobal('getConsoleUser', async () => user)
  vi.stubGlobal('requireConsoleUser', async () => {
    if (!user) throw Object.assign(new Error('Unauthorized'), { statusCode: 401 })
    return user
  })
  vi.stubGlobal('setResponseHeader', () => {})
  list = (await import('../../layers/dcsn/server/api/dcsn/admin/connections/index.get')).default as any
  revoke = (await import('../../layers/dcsn/server/api/dcsn/admin/connections/[grantId].delete')).default as any
  me = (await import('../../layers/dcsn/server/api/dcsn/admin/me.get')).default as any
})

async function connect(sub: string, name: string): Promise<TokenResponse & { grantId: string }> {
  const reg = await registerClient(repo.clients, { client_name: 'Claude', redirect_uris: [REDIRECT] })
  if ('error' in reg) throw new Error('register failed')
  const grantId = newGrantId()
  const now = new Date()
  const code = await createAuthCode(repo, { clientId: reg.client_id, redirectUri: REDIRECT, codeChallenge: CHALLENGE, sub, name, grantId, now })
  const t = await exchangeToken(repo, { grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER }, now, ORIGIN) as TokenResponse
  return { ...t, grantId }
}

const ADMIN = { sub: 'admin-1', name: '管理員', loginAt: 0 }
const PM = { sub: 'pm-1', name: 'PM 小明', loginAt: 0 }

beforeEach(() => {
  repo = memOauthRepo()
  audits.length = 0
  cfg.config.dcsnAdminSubs = ' admin-1 , other-admin,, '
  user = null
})

describe('管理員名單', () => {
  it('逗號分隔、去前後空白、略過空項目；空字串或沒設 = 沒有人', () => {
    expect([...parseDcsnAdminSubs(' a , b,,c ')]).toEqual(['a', 'b', 'c'])
    expect(parseDcsnAdminSubs('').size).toBe(0)
    expect(parseDcsnAdminSubs(undefined).size).toBe(0)
    expect(isDcsnAdminSub(' a , b', 'a')).toBe(true)
    expect(isDcsnAdminSub(' a , b', ' b ')).toBe(true)
    expect(isDcsnAdminSub('a', 'ab')).toBe(false)
    expect(isDcsnAdminSub('', '')).toBe(false)
    expect(isDcsnAdminSub(',,', '')).toBe(false)
  })
})

describe('/api/dcsn/admin/*', () => {
  it('非管理員：列出與撤銷都 403，連線沒被撤銷；me 回 isAdmin:false', async () => {
    const t = await connect('pm-2', 'Amy')
    user = PM
    await expect(list(fakeEvent())).rejects.toMatchObject({ statusCode: 403 })
    await expect(revoke(fakeEvent({ params: { grantId: t.grantId } }))).rejects.toMatchObject({ statusCode: 403 })
    expect(await verifyBearer(repo, `Bearer ${t.access_token}`, new Date())).not.toBeNull()
    expect(await me(fakeEvent())).toEqual({ isAdmin: false })
    expect(audits).toHaveLength(0)
  })

  it('名單為空時所有人（包括原本的管理員）都 403', async () => {
    cfg.config.dcsnAdminSubs = ''
    user = ADMIN
    await expect(list(fakeEvent())).rejects.toMatchObject({ statusCode: 403 })
    await expect(revoke(fakeEvent({ params: { grantId: 'x' } }))).rejects.toMatchObject({ statusCode: 403 })
    expect(await me(fakeEvent())).toEqual({ isAdmin: false })
    delete cfg.config.dcsnAdminSubs
    await expect(list(fakeEvent())).rejects.toMatchObject({ statusCode: 403 })
  })

  it('沒登入 → 401', async () => {
    await expect(list(fakeEvent())).rejects.toMatchObject({ statusCode: 401 })
  })

  it('管理員：列出所有人的連線、撤銷別人的連線後 /mcp 驗證失敗、記操作紀錄；me 只回 isAdmin 不回名單', async () => {
    const amy = await connect('pm-2', 'Amy')
    await connect('pm-3', 'Bob')
    user = ADMIN
    const me1 = await me(fakeEvent())
    expect(me1).toEqual({ isAdmin: true })
    const rows = await list(fakeEvent())
    expect(rows.map((r: any) => r.userName).sort()).toEqual(['Amy', 'Bob'])
    expect(JSON.stringify(rows)).not.toContain(amy.access_token)
    expect(await revoke(fakeEvent({ params: { grantId: amy.grantId } }))).toEqual({ ok: true })
    expect(await verifyBearer(repo, `Bearer ${amy.access_token}`, new Date())).toBeNull()
    expect((await list(fakeEvent())).map((r: any) => r.userName)).toEqual(['Bob'])
    expect(audits).toMatchObject([{ action: 'dcsn.oauth.admin_revoke', actor: { sub: 'admin-1', name: '管理員' }, result: 'ok' }])
    expect(JSON.stringify(audits)).not.toContain(amy.refresh_token)
    await expect(revoke(fakeEvent({ params: { grantId: amy.grantId } }))).rejects.toMatchObject({ statusCode: 404 })
  })
})

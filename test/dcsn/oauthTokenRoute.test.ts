import { createHash } from 'node:crypto'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { stubNitroGlobals } from '../figma-capture/nitroGlobals'
import { createAuthCode, newGrantId } from '../../layers/dcsn/server/utils/oauth/token'
import { memOauthRepo } from './memRepo'

const repo = memOauthRepo()
vi.mock('../../layers/dcsn/server/utils/deps', () => ({ mongoOauthRepo: () => repo, oauthAuditOf: () => ({ audit: async () => {}, ensureAuditStore: async () => {}, ip: '1.2.3.4' }) }))

const ORIGIN = 'https://console.example.com'
const VERIFIER = 'v'.repeat(50)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')
const REDIRECT = 'http://127.0.0.1:33418/cb'

let stub: { config: Record<string, unknown> }
let handler: (e: any) => Promise<any>
const status = { code: 200 }

beforeAll(async () => {
  stub = stubNitroGlobals({ publicOrigin: ORIGIN, dcsnMcpEnabled: 'true' })
  vi.stubGlobal('setResponseHeader', (e: any, k: string, v: string) => { e.headers[k] = v })
  vi.stubGlobal('setResponseStatus', (_e: any, c: number) => { status.code = c })
  vi.stubGlobal('readRawBody', async (e: any) => e.raw)
  handler = (await import('../../layers/dcsn/server/routes/oauth/token.post')).default as any
})

async function newCode() {
  const c = await repo.clients.insert({ clientId: 'c' + repo.clientRows.length, clientName: 'x', redirectUris: [REDIRECT] })
  const code = await createAuthCode(repo, { clientId: c.clientId, redirectUri: REDIRECT, codeChallenge: CHALLENGE, sub: 'u', name: 'N', grantId: newGrantId(), now: new Date() })
  return { clientId: c.clientId, code }
}

describe('總開關關閉', () => {
  it('/oauth/token 回 503 JSON、/oauth/authorize 回 503 純文字，且不碰資料', async () => {
    const authorize = (await import('../../layers/dcsn/server/routes/oauth/authorize.get')).default as any
    stub.config.dcsnMcpEnabled = 'false'
    try {
      const before = repo.codeRows.length
      status.code = 200
      expect(await handler({ headers: {}, body: { grant_type: 'password' } })).toEqual({ error: 'temporarily_unavailable' })
      expect(status.code).toBe(503)
      status.code = 200
      const e: any = { headers: {}, query: { client_id: 'x' } }
      expect(await authorize(e)).toBe('服務暫時停用')
      expect(status.code).toBe(503)
      expect(repo.requestRows).toHaveLength(0)
      expect(repo.codeRows).toHaveLength(before)
    }
    finally { stub.config.dcsnMcpEnabled = 'true' }
  })
})

describe('POST /oauth/token', () => {
  it('application/x-www-form-urlencoded 原始內容會被解析（readBody 沒給物件時）', async () => {
    const { clientId, code } = await newCode()
    const raw = new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: VERIFIER }).toString()
    const e: any = { headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: undefined, raw }
    status.code = 200
    const out = await handler(e)
    expect(out).toMatchObject({ token_type: 'Bearer', expires_in: 3600 })
    expect(e.headers['Cache-Control']).toBe('no-store')
  })
  it('readBody 已是物件也可以；錯誤回 400 與 RFC 6749 JSON', async () => {
    const { clientId, code } = await newCode()
    const e: any = { headers: {}, body: { grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: 'w'.repeat(50) } }
    status.code = 200
    expect(await handler(e)).toMatchObject({ error: 'invalid_grant' })
    expect(status.code).toBe(400)
    const e2: any = { headers: {}, body: undefined, raw: 'grant_type=password' }
    expect(await handler(e2)).toMatchObject({ error: 'unsupported_grant_type' })
  })
})

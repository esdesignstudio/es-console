process.env.TOOLS_ALLOW_PRIVATE = '1'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { stubNitroGlobals } from '../figma-capture/nitroGlobals'
import { hashToken } from '../../layers/dcsn/server/utils/secret'
import { memOauthRepo, memSiteRepo } from './memRepo'

const ORIGIN = 'https://console.example.com'
const oauth = memOauthRepo()
const sites = memSiteRepo()
vi.mock('../../layers/dcsn/server/utils/deps', () => ({
  mongoOauthRepo: () => oauth,
  dcsnDepsOf: (_e: unknown, user: { sub: string, name: string }) => ({ repo: sites, key: 'k'.repeat(32), ip: '9.9.9.9', actor: user }),
}))

let stub: { config: Record<string, unknown> }
let handler: (e: any) => Promise<any>
const T = (kind: 'access' | 'refresh', raw: string, expiresAt = new Date(Date.now() + 3600_000)) =>
  oauth.tokens.insert({ hash: hashToken(raw), kind, grantId: 'g1', clientId: 'c1', sub: 'u1', name: 'PM', expiresAt })

beforeAll(async () => {
  stub = stubNitroGlobals({ publicOrigin: ORIGIN, dcsnMcpEnabled: 'true' })
  vi.stubGlobal('setResponseHeader', (e: any, k: string, v: string) => { e.node?.res ? e.node.res.setHeader(k, v) : (e.respHeaders ??= {})[k] = v })
  vi.stubGlobal('setResponseStatus', (e: any, c: number) => { e.node?.res ? (e.node.res.statusCode = c) : (e.respStatus = c) })
  handler = (await import('../../layers/dcsn/server/routes/mcp')).default as any
  await T('access', 'dat_good')
  await T('refresh', 'drt_good')
  await T('access', 'dat_expired', new Date(Date.now() - 1000))
})

const ev = (over: Record<string, unknown> = {}): any => ({ method: 'POST', headers: {}, ...over })

describe('/mcp 路由', () => {
  it('總開關關閉 → 503', async () => {
    stub.config.dcsnMcpEnabled = 'false'
    try {
      const e = ev({ headers: { authorization: 'Bearer dat_good' } })
      expect(await handler(e)).toEqual({ error: 'temporarily_unavailable' })
      expect(e.respStatus).toBe(503)
    } finally { stub.config.dcsnMcpEnabled = 'true' }
  })

  it('沒有 Bearer、過期、refresh token → 401 且帶 WWW-Authenticate resource_metadata', async () => {
    for (const authorization of [undefined, 'Bearer nope', 'Bearer dat_expired', 'Bearer drt_good']) {
      const e = ev({ headers: authorization ? { authorization } : {} })
      expect(await handler(e)).toEqual({ error: 'unauthorized' })
      expect(e.respStatus).toBe(401)
      expect(e.respHeaders['WWW-Authenticate']).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`)
    }
  })

  it('GET、DELETE → 405', async () => {
    for (const method of ['GET', 'DELETE']) {
      const e = ev({ method, headers: { authorization: 'Bearer dat_good' } })
      await handler(e)
      expect(e.respStatus).toBe(405)
      expect(e.respHeaders.Allow).toBe('POST')
    }
  })

  describe('POST（真的走 SDK transport）', () => {
    let srv: Server
    let base = ''
    beforeAll(async () => {
      srv = createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', c => chunks.push(c))
        req.on('end', async () => {
          const raw = Buffer.concat(chunks).toString('utf8')
          const e = { method: req.method, headers: req.headers, node: { req, res }, body: raw ? JSON.parse(raw) : undefined }
          const out = await handler(e)
          if (!res.writableEnded) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(out)) }
        })
      })
      await new Promise<void>(r => srv.listen(0, '127.0.0.1', r))
      base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
    })
    afterAll(() => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()) }))

    const rpc = (body: unknown, auth = 'Bearer dat_good') => fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(auth ? { authorization: auth } : {}) },
      body: JSON.stringify(body),
    })

    it('initialize 與 tools/list 回 JSON，伺服器說明在 initialize 裡', async () => {
      const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
      expect(init.status).toBe(200)
      expect(init.headers.get('content-type')).toContain('application/json')
      const j = await init.json() as { result: { instructions: string } }
      expect(j.result.instructions).toContain('list_sites')
      const list = await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json() as { result: { tools: { name: string }[] } }
      expect(list.result.tools.map(t => t.name)).toContain('list_sites')
    })

    it('tools/call list_sites 用 token 的使用者呼叫', async () => {
      await sites.insert({ key: 'demo', name: '示範站', env: 'test', backendUrl: 'http://x', username: 'u', passwordEnc: 'x', enabledUntil: null, createdBy: { sub: 'a', name: 'A' } })
      const r = await (await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_sites', arguments: {} } })).json() as { result: { content: { text: string }[] } }
      expect(JSON.parse(r.result.content[0]!.text).sites[0]).toMatchObject({ key: 'demo', open: false })
    })

    it('沒帶 Bearer 走 HTTP 也是 401', async () => {
      const r = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, '')
      expect(r.status).toBe(401)
    })
  })
})

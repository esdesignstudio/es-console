// 臘腸狗（dcsn）假伺服器：測試用，後面的任務在 routes 表加路由即可。
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeUser { password: string; role: string; name?: string; tokenVersion?: number; failed?: number; lockedUntil?: number }

export interface FakeState {
  users: Record<string, FakeUser>
  languages: unknown
  contentList: unknown[]
  schemas: Record<string, unknown>
  singles: Record<string, unknown>
  collections: Record<string, unknown[]>
  media: unknown[]
  categories: unknown[]
  [key: string]: unknown
}

export interface FakeCall { method: string; path: string; query: Record<string, string>; body: unknown }

export interface FakeReq {
  method: string
  path: string
  query: Record<string, string>
  body: unknown
  headers: IncomingMessage['headers']
  /** 已驗證的登入者；沒帶或失效為 null */
  user: { username: string; user: FakeUser } | null
  params: Record<string, string>
}
export interface FakeRes { status: number; json?: unknown; text?: string; headers?: Record<string, string>; delay?: number }
export interface FakeCtx { state: FakeState; now: () => number; send: (status: number, json: unknown) => FakeRes }
export type FakeHandler = (req: FakeReq, ctx: FakeCtx) => FakeRes | Promise<FakeRes | undefined> | undefined

export interface FakeDcsn {
  base: string
  state: FakeState
  calls: FakeCall[]
  close(): Promise<void>
}

export interface FakeOpts extends Partial<Omit<FakeState, 'users'>> {
  users?: Record<string, { password: string; role: string; name?: string }>
  now?: () => number
  /** 額外路由（method + path 樣式，如 'GET /dcsn/single/:id'） */
  routes?: Record<string, FakeHandler>
}

const LOCK_AFTER = 5
const LOCK_MS = 30 * 60_000

function compile(pattern: string) {
  const [method, path] = pattern.split(' ') as [string, string]
  const names: string[] = []
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)' }) + '$')
  return { method, re, names }
}

function parseMultipart(raw: Buffer, contentType: string) {
  const boundary = /boundary=(.+)$/.exec(contentType)?.[1] ?? ''
  const text = raw.toString('latin1')
  const headEnd = text.indexOf('\r\n\r\n')
  const head = Buffer.from(text.slice(0, headEnd), 'latin1').toString('utf8')
  const dataStart = headEnd + 4
  const dataEnd = text.lastIndexOf(`\r\n--${boundary}--`)
  return {
    contentType,
    field: /name="([^"]*)"/.exec(head)?.[1] ?? '',
    filename: /filename="([^"]*)"/.exec(head)?.[1] ?? '',
    fileContentType: /Content-Type: ([^\r\n]+)/i.exec(head)?.[1] ?? '',
    data: raw.subarray(dataStart, dataEnd),
  }
}

export async function startFakeDcsn(opts: FakeOpts = {}): Promise<FakeDcsn> {
  const now = opts.now ?? (() => Date.now())
  const state: FakeState = {
    languages: { defaultLanguage: 'zh-TW', list: [{ label: '繁體中文', value: 'zh-TW' }] },
    contentList: [], schemas: {}, singles: {}, collections: {}, media: [], categories: [],
    ...opts,
    users: Object.fromEntries(Object.entries(opts.users ?? {}).map(([k, u]) => [k, { tokenVersion: 0, failed: 0, ...u }])),
  }
  delete (state as Record<string, unknown>).now
  delete (state as Record<string, unknown>).routes
  const calls: FakeCall[] = []

  const send = (status: number, json: unknown): FakeRes => ({ status, json })
  const authUser = (header: string | undefined) => {
    const m = /^Bearer (.+)$/.exec(header ?? '')
    const t = /^fake\.(.+)\.(\d+)$/.exec(m?.[1] ?? '')
    const u = t && state.users[t[1]!]
    return u && u.tokenVersion === Number(t![2]) ? { username: t![1]!, user: u } : null
  }

  const builtin: Record<string, FakeHandler> = {
    'POST /dcsn/login': (req, ctx) => {
      const b = (req.body ?? {}) as Record<string, string>
      const u = state.users[b.username ?? '']
      if (u?.lockedUntil && u.lockedUntil > ctx.now()) {
        return ctx.send(423, { error: 'account_locked', locked_until: new Date(u.lockedUntil).toISOString(), remain_minutes: Math.ceil((u.lockedUntil - ctx.now()) / 60_000) })
      }
      if (!u || u.password !== b.password) {
        if (u) {
          u.failed = (u.failed ?? 0) + 1
          if (u.failed >= LOCK_AFTER) { u.lockedUntil = ctx.now() + LOCK_MS; u.failed = 0 }
        }
        return ctx.send(401, { error: 'invalid_credentials' })
      }
      u.failed = 0
      u.lockedUntil = undefined
      u.tokenVersion = (u.tokenVersion ?? 0) + 1
      return ctx.send(200, { token: `fake.${b.username}.${u.tokenVersion}`, name: u.name ?? b.username, role: u.role, email: `${b.username}@example.test`, language: 'zh-TW' })
    },
    'GET /dcsn/get_login_user': (req, ctx) => {
      if (!req.user) return ctx.send(401, { error: 'unauthorized' })
      return ctx.send(200, { username: req.user.username, name: req.user.user.name ?? req.user.username, role: req.user.user.role })
    },
    // 以下是 http.test.ts 用的測試專用路由
    'GET /dcsn/redirect': () => ({ status: 302, headers: { Location: '/dcsn/get_login_user' } }),
    'GET /dcsn/huge': () => ({ status: 200, text: 'x'.repeat(26 * 1024 * 1024) }),
    'GET /dcsn/slow': () => ({ status: 200, text: 'late', delay: 2000 }),
    'GET /dcsn/plain': () => ({ status: 200, text: 'hello' }),
    'POST /dcsn/echo': (_req, ctx) => ctx.send(200, { ok: true }),
    'POST /dcsn/upload': (_req, ctx) => ctx.send(200, { ok: true }),
  }
  const routes = Object.entries({ ...builtin, ...(opts.routes ?? {}) }).map(([k, h]) => ({ ...compile(k), h }))

  const server = createServer(async (rq: IncomingMessage, rs: ServerResponse) => {
    const chunks: Buffer[] = []
    for await (const c of rq) chunks.push(c as Buffer)
    const raw = Buffer.concat(chunks)
    const url = new URL(rq.url ?? '/', 'http://x')
    const ct = rq.headers['content-type'] ?? ''
    let body: unknown = undefined
    if (raw.length) {
      if (ct.startsWith('application/json')) { try { body = JSON.parse(raw.toString('utf8')) } catch { body = null } }
      else if (ct.startsWith('application/x-www-form-urlencoded')) body = Object.fromEntries(new URLSearchParams(raw.toString('utf8')))
      else if (ct.startsWith('multipart/form-data')) body = parseMultipart(raw, ct)
    }
    const query = Object.fromEntries(url.searchParams)
    const method = rq.method ?? 'GET'
    calls.push({ method, path: url.pathname, query, body })
    let out: FakeRes = { status: 404, json: { error: 'not_found' } }
    for (const r of routes) {
      const m = r.method === method && r.re.exec(url.pathname)
      if (!m) continue
      const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1]!)]))
      const res = await r.h({ method, path: url.pathname, query, body, headers: rq.headers, user: authUser(rq.headers.authorization), params }, { state, now, send })
      if (res) out = res
      break
    }
    if (out.delay) await new Promise(r => setTimeout(r, out.delay))
    if (rs.destroyed) return
    const payload = out.text ?? (out.json === undefined ? '' : JSON.stringify(out.json))
    rs.writeHead(out.status, { ...(out.text === undefined ? { 'Content-Type': 'application/json' } : {}), ...out.headers })
    rs.end(payload)
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}`,
    state,
    calls,
    close: () => new Promise<void>((res) => { server.closeAllConnections(); server.close(() => res()) }),
  }
}

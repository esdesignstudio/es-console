import { createApp, createRouter, defineEventHandler, toWebHandler, getCookie } from 'h3'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const SECRET = 's'.repeat(40)
let cookieSecure: unknown = true

beforeAll(() => {
  vi.stubGlobal('useRuntimeConfig', () => ({ sessionSecret: SECRET, cookieSecure }))
  vi.stubGlobal('createError', (o: unknown) => Object.assign(new Error('x'), o))
})
afterEach(() => { vi.useRealTimers(); cookieSecure = true })

async function setup() {
  const s = await import('../server/utils/session')
  const router = createRouter()
  router.get('/me', defineEventHandler(async (e) => ({ user: await s.getConsoleUser(e) })))
  router.get('/login', defineEventHandler(async (e) => { await s.setConsoleUser(e, { sub: 'u', name: 'U' }); return 'ok' }))
  const app = createApp().use(router)
  const handler = toWebHandler(app)
  const call = (path: string, cookie?: string) =>
    handler(new Request(`http://x${path}`, { headers: cookie ? { cookie } : {} }))
  const cookieOf = (r: Response) => (r.headers.get('set-cookie') ?? '').split(';')[0]!
  return { s, call, cookieOf }
}

describe('session', () => {
  it('沒有 session cookie 的請求不建立匿名 session', async () => {
    const { call } = await setup()
    const r = await call('/me')
    expect(await r.json()).toEqual({ user: null })
    expect(r.headers.get('set-cookie')).toBeNull()
  })

  it('登入時間 = 新 session 的建立時間：先有匿名 session 隔 6 小時再登入，仍有 8 小時；id 也換新', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-02T09:00:00Z'))
    const { s, call, cookieOf } = await setup()
    // 模擬舊的（匿名）session：直接用 h3 的 useSession 建一個。
    const { useSession, createApp: ca, createRouter: cr, defineEventHandler: dh, toWebHandler: tw } = await import('h3')
    const r0 = cr().get('/anon', dh(async (e) => { await useSession(e, { name: s.SESSION_NAME, password: SECRET, maxAge: s.SESSION_MAX_AGE_S }); return 'a' }))
    const anon = await tw(ca().use(r0))(new Request('http://x/anon'))
    const oldCookie = cookieOf(anon)
    expect(oldCookie).toContain(s.SESSION_NAME)

    vi.setSystemTime(new Date('2026-12-02T15:00:00Z'))
    const login = await call('/login', oldCookie)
    const newCookie = cookieOf(login)
    expect(newCookie).not.toBe(oldCookie)
    const expires = /expires=([^;]+)/i.exec(login.headers.get('set-cookie')!)![1]!
    expect(new Date(expires).toISOString()).toBe('2026-12-02T23:00:00.000Z')

    vi.setSystemTime(new Date('2026-12-02T22:59:00Z'))
    expect((await (await call('/me', newCookie)).json()).user).toMatchObject({ sub: 'u', name: 'U' })
    vi.setSystemTime(new Date('2026-12-02T23:01:00Z'))
    expect((await (await call('/me', newCookie)).json()).user).toBeNull()
  })

  it('cookieSecureOf 把字串 "false" 當 false', async () => {
    const { s } = await setup()
    const ev = {} as never
    cookieSecure = 'false'; expect(s.cookieSecureOf(ev)).toBe(false)
    cookieSecure = 'true'; expect(s.cookieSecureOf(ev)).toBe(true)
    cookieSecure = true; expect(s.cookieSecureOf(ev)).toBe(true)
  })

  it('session cookie 帶 Secure 與 HttpOnly', async () => {
    const { call } = await setup()
    const r = await call('/login')
    expect(r.headers.get('set-cookie')).toMatch(/Secure/i)
    expect(r.headers.get('set-cookie')).toMatch(/HttpOnly/i)
  })
})

process.env.TOOLS_ALLOW_PRIVATE = '1'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dcsnRequest } from '../../layers/dcsn/server/utils/http'
import { encryptSecret } from '../../layers/dcsn/server/utils/secret'
import { DcsnAuthError, DcsnSession, dropDcsnSession, getDcsnSession, sessionCookieFrom, type SiteCredentials } from '../../layers/dcsn/server/utils/session'
import { startFakeDcsn, type FakeDcsn } from './fakeDcsn'

const KEY = 'k'.repeat(32)
const PW = 'secret-pw-123'
let fake: FakeDcsn
let t = 1_000_000
/** 讓 who=b 的請求卡住，直到測試放行 */
let gate: Promise<void> = Promise.resolve()
const now = () => t

const cred = (over: Partial<SiteCredentials> = {}, pw = PW): SiteCredentials =>
  ({ siteId: 's1', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(pw, KEY), ...over })
const logins = () => fake.calls.filter(c => c.path === '/dcsn/login').length
const someoneElseLogsIn = () => dcsnRequest(fake.base, 'POST', '/dcsn/login', { body: { form: { username: 'dev', password: PW } } })

beforeAll(async () => {
  fake = await startFakeDcsn({
    now,
    users: { dev: { password: PW, role: 'developer' }, dev3: { password: PW, role: 'developer' }, dev4: { password: PW, role: 'developer' }, locked: { password: 'x', role: 'developer' } },
    routes: {
      'GET /dcsn/gated401': async (req, ctx) => { if (req.query.who === 'b') await gate; return ctx.send(401, { error: 'unauthorized' }) },
      'GET /dcsn/always401': (_r, ctx) => ctx.send(401, { error: 'unauthorized' }),
    },
  })
})
afterAll(() => fake.close())

describe('DcsnSession', () => {
  it('並行請求只登入一次', async () => {
    const before = logins()
    const s = new DcsnSession(cred(), KEY, now)
    await Promise.all([1, 2, 3].map(() => s.call('GET', '/dcsn/get_login_user')))
    expect(logins() - before).toBe(1)
  })

  it('token 會重用，不重複登入', async () => {
    const s = new DcsnSession(cred(), KEY, now)
    await s.call('GET', '/dcsn/get_login_user')
    const before = logins()
    const r = await s.call('GET', '/dcsn/get_login_user')
    expect(r.status).toBe(200)
    expect(logins()).toBe(before)
  })

  it('401 後只重登一次', async () => {
    const s = new DcsnSession(cred(), KEY, now)
    await s.call('GET', '/dcsn/get_login_user')
    await someoneElseLogsIn()
    const before = logins()
    const r = await s.call('GET', '/dcsn/get_login_user')
    expect(r.status).toBe(200)
    expect(logins() - before).toBe(1)
  })

  it('並行請求同時遇到 401 也只重登一次', async () => {
    const s = new DcsnSession(cred(), KEY, now)
    await s.call('GET', '/dcsn/get_login_user')
    await someoneElseLogsIn()
    const before = logins()
    const rs = await Promise.all([1, 2, 3].map(() => s.call('GET', '/dcsn/get_login_user')))
    expect(rs.every(r => r.status === 200)).toBe(true)
    expect(logins() - before).toBe(1)
  })

  it('重登後仍 401 → UNAUTHORIZED_AFTER_RELOGIN，並進入 30 分鐘封鎖', async () => {
    const s = new DcsnSession(cred(), KEY, now)
    await expect(s.call('GET', '/dcsn/always401')).rejects.toMatchObject({ code: 'UNAUTHORIZED_AFTER_RELOGIN' })
    const before = logins()
    await expect(s.call('GET', '/dcsn/get_login_user')).rejects.toMatchObject({ code: 'LOGIN_BLOCKED' })
    expect(logins()).toBe(before)
  })

  it('並行 401：先到的重登失敗並封鎖，後處理 401 的請求不能再開登入', async () => {
    const s = new DcsnSession(cred({ username: 'dev3' }), KEY, now)
    await s.call('GET', '/dcsn/get_login_user')
    let release!: () => void
    gate = new Promise<void>((r) => { release = r })
    const b = s.call('GET', '/dcsn/gated401', { query: { who: 'b' } }).catch(x => x)
    const wait = async (cond: () => boolean) => { for (let i = 0; i < 200 && !cond(); i++) await new Promise(r => setTimeout(r, 5)) }
    await wait(() => fake.calls.some(c => c.path === '/dcsn/gated401'))
    fake.state.users.dev3!.password = 'changed'
    await expect(s.call('GET', '/dcsn/gated401', { query: { who: 'a' } })).rejects.toMatchObject({ code: 'LOGIN_FAILED' })
    const n = logins()
    release()
    expect(await b).toMatchObject({ code: 'LOGIN_BLOCKED' })
    expect(logins()).toBe(n)
  })

  it('並行 401：重登後仍 401 而封鎖時，另一個請求不能再開登入', async () => {
    const s = new DcsnSession(cred({ username: 'dev4' }), KEY, now)
    await s.call('GET', '/dcsn/get_login_user')
    let release!: () => void
    gate = new Promise<void>((r) => { release = r })
    const b = s.call('GET', '/dcsn/gated401', { query: { who: 'b' } }).catch(x => x)
    await expect(s.call('GET', '/dcsn/gated401', { query: { who: 'a' } })).rejects.toMatchObject({ code: 'UNAUTHORIZED_AFTER_RELOGIN' })
    const n = logins()
    release()
    expect(await b).toMatchObject({ code: 'LOGIN_BLOCKED' })
    expect(logins()).toBe(n)
  })

  it('登入失敗後 30 分鐘內不再嘗試', async () => {
    const s = new DcsnSession(cred({}, 'wrong'), KEY, now)
    await expect(s.call('GET', '/dcsn/get_login_user')).rejects.toMatchObject({ code: 'LOGIN_FAILED' })
    const n = logins()
    await expect(s.call('GET', '/dcsn/get_login_user')).rejects.toMatchObject({ code: 'LOGIN_BLOCKED' })
    expect(logins()).toBe(n)
    t += 30 * 60_000 + 1000
    await expect(s.call('GET', '/dcsn/get_login_user')).rejects.toMatchObject({ code: 'LOGIN_FAILED' })
    expect(logins()).toBe(n + 1)
  })

  it('account_locked → ACCOUNT_LOCKED（依回應內容判斷）', async () => {
    for (let i = 0; i < 5; i++) {
      await dcsnRequest(fake.base, 'POST', '/dcsn/login', { body: { form: { username: 'locked', password: 'bad' } } })
    }
    const s = new DcsnSession(cred({ username: 'locked' }, 'x'), KEY, now)
    await expect(s.call('GET', '/dcsn/get_login_user')).rejects.toMatchObject({ code: 'ACCOUNT_LOCKED' })
    await expect(s.call('GET', '/dcsn/get_login_user')).rejects.toMatchObject({ code: 'LOGIN_BLOCKED' })
  })

  it('網路錯誤原樣丟出，不觸發封鎖', async () => {
    const s = new DcsnSession(cred({ backendUrl: 'http://127.0.0.1:1' }), KEY, now)
    await expect(s.call('GET', '/dcsn/get_login_user')).rejects.toMatchObject({ code: 'NETWORK' })
    await expect(s.call('GET', '/dcsn/get_login_user')).rejects.toMatchObject({ code: 'NETWORK' })
  })

  it('invalidate 後會重新登入', async () => {
    const s = new DcsnSession(cred(), KEY, now)
    await s.call('GET', '/dcsn/get_login_user')
    const before = logins()
    s.invalidate()
    await s.call('GET', '/dcsn/get_login_user')
    expect(logins() - before).toBe(1)
  })

  it('錯誤訊息不含密碼、帳號或 token', async () => {
    const s = new DcsnSession(cred({}, 'wrong-pw-xyz'), KEY, now)
    const e = await s.call('GET', '/dcsn/get_login_user').catch(x => x) as DcsnAuthError
    expect(e).toBeInstanceOf(DcsnAuthError)
    expect(`${e.message} ${e.stack}`).not.toContain('wrong-pw-xyz')
    expect(e.message).not.toContain('dev')
    const s2 = new DcsnSession(cred(), KEY, now)
    const e2 = await s2.call('GET', '/dcsn/always401').catch(x => x) as DcsnAuthError
    expect(e2.message).not.toMatch(/fake\./)
    expect(e2.message).not.toContain(PW)
  })
})

describe('getDcsnSession / dropDcsnSession', () => {
  it('同 siteId 共用同一個實例，drop 後重建', () => {
    const a = getDcsnSession(cred({ siteId: 'shared' }), KEY)
    expect(getDcsnSession(cred({ siteId: 'shared' }), KEY)).toBe(a)
    expect(getDcsnSession(cred({ siteId: 'other' }), KEY)).not.toBe(a)
    dropDcsnSession('shared')
    expect(getDcsnSession(cred({ siteId: 'shared' }), KEY)).not.toBe(a)
  })
})

describe('新版臘腸狗：cookie 登入', () => {
  let cf: FakeDcsn
  let tf: FakeDcsn
  const ccred = (base: string, over: Partial<SiteCredentials> = {}): SiteCredentials =>
    ({ siteId: 'c1', backendUrl: base, username: 'dev', passwordEnc: encryptSecret(PW, KEY), ...over })
  beforeAll(async () => {
    cf = await startFakeDcsn({
      now,
      users: { dev: { password: PW, role: 'developer' } },
      routes: { 'POST /dcsn/echo': (req, ctx) => (req.user ? ctx.send(200, { ok: true }) : ctx.send(401, { error: 'unauthorized' })) },
    })
    tf = await startFakeDcsn({ now, users: { dev: { password: PW, role: 'developer' } }, cookieAuth: true, twoFactor: true })
  })
  afterAll(async () => { await cf.close(); await tf.close() })

  it('用 admin_session cookie 帶憑證，不帶 Bearer；寫入有 X-CMS-Request', async () => {
    const c2 = await startFakeDcsn({
      now,
      users: { dev: { password: PW, role: 'developer' } },
      cookieAuth: true,
      routes: { 'POST /dcsn/echo': (req, ctx) => (req.user ? ctx.send(200, { ok: true }) : ctx.send(401, { error: 'unauthorized' })) },
    })
    try {
      const s = new DcsnSession(ccred(c2.base), KEY, now)
      const r = await s.call('GET', '/dcsn/get_login_user')
      expect(r.status).toBe(200)
      expect((r.json as { role: string }).role).toBe('developer')
      const w = await s.call('POST', '/dcsn/echo', { body: { json: {} } })
      expect(w.status).toBe(200)
      const used = c2.calls.filter(c => c.path !== '/dcsn/login')
      expect(used.every(c => /admin_session=fake\.dev\.\d+/.test(String(c.headers.cookie)) && !c.headers.authorization)).toBe(true)
      expect(c2.calls.find(c => c.path === '/dcsn/echo')?.headers['x-cms-request']).toBe('1')
    } finally { await c2.close() }
  })

  it('cookie 失效（別人登入）後重登一次', async () => {
    const c3 = await startFakeDcsn({ now, users: { dev: { password: PW, role: 'developer' } }, cookieAuth: true })
    try {
      const s = new DcsnSession(ccred(c3.base), KEY, now)
      await s.call('GET', '/dcsn/get_login_user')
      await dcsnRequest(c3.base, 'POST', '/dcsn/login', { body: { form: { username: 'dev', password: PW } } })
      const n = c3.calls.filter(c => c.path === '/dcsn/login').length
      const r = await s.call('GET', '/dcsn/get_login_user')
      expect(r.status).toBe(200)
      expect(c3.calls.filter(c => c.path === '/dcsn/login').length - n).toBe(1)
    } finally { await c3.close() }
  })

  it('舊版（回應有 token）仍用 Bearer', async () => {
    const s = new DcsnSession(ccred(cf.base), KEY, now)
    expect((await s.call('GET', '/dcsn/get_login_user')).status).toBe(200)
    const last = cf.calls.at(-1)!
    expect(String(last.headers.authorization)).toMatch(/^Bearer fake\.dev\./)
    expect(last.headers.cookie).toBeUndefined()
  })

  it('開了兩步驟驗證 → TWO_FACTOR_REQUIRED，並封鎖 30 分鐘', async () => {
    const s = new DcsnSession(ccred(tf.base), KEY, now)
    await expect(s.call('GET', '/dcsn/get_login_user')).rejects.toMatchObject({ code: 'TWO_FACTOR_REQUIRED' })
    const n = tf.calls.filter(c => c.path === '/dcsn/login').length
    await expect(s.call('GET', '/dcsn/get_login_user')).rejects.toMatchObject({ code: 'LOGIN_BLOCKED' })
    expect(tf.calls.filter(c => c.path === '/dcsn/login').length).toBe(n)
  })

  it('sessionCookieFrom：只取 admin_session、忽略清除用的空值', () => {
    expect(sessionCookieFrom(undefined)).toBeNull()
    expect(sessionCookieFrom(['other=1; Path=/', 'admin_session=abc.def; Path=/dcsn; HttpOnly'])).toBe('abc.def')
    expect(sessionCookieFrom(['admin_session=; Path=/dcsn; Max-Age=0'])).toBeNull()
    expect(sessionCookieFrom(['xadmin_session=zzz'])).toBeNull()
  })
})

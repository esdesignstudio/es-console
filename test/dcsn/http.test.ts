process.env.TOOLS_ALLOW_PRIVATE = '1'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DcsnHttpError, dcsnRequest } from '../../layers/dcsn/server/utils/http'
import { startFakeDcsn, type FakeDcsn } from './fakeDcsn'

let fake: FakeDcsn

beforeAll(async () => {
  fake = await startFakeDcsn({ users: { dev: { password: 'pw', role: 'developer' } } })
})
afterAll(async () => { await fake.close() })

describe('dcsnRequest', () => {
  it('form 登入拿到 token，帶 Bearer 呼叫成功', async () => {
    const login = await dcsnRequest(fake.base, 'POST', '/dcsn/login', { body: { form: { username: 'dev', password: 'pw' } } })
    expect(login.status).toBe(200)
    const token = (login.json as { token: string }).token
    expect(typeof token).toBe('string')
    const me = await dcsnRequest(fake.base, 'GET', '/dcsn/get_login_user', { token })
    expect(me.status).toBe(200)
    expect((me.json as { role: string }).role).toBe('developer')
    const noAuth = await dcsnRequest(fake.base, 'GET', '/dcsn/get_login_user')
    expect(noAuth.status).toBe(401)
  })

  it('query 會組進網址，undefined 的值略過', async () => {
    await dcsnRequest(fake.base, 'GET', '/dcsn/get_login_user', { query: { a: 1, b: undefined, c: 'x y' } })
    const last = fake.calls[fake.calls.length - 1]!
    expect(last.query).toEqual({ a: '1', c: 'x y' })
  })

  it('path 不是 /dcsn/ 開頭 → BAD_PATH', async () => {
    await expect(dcsnRequest(fake.base, 'GET', '/api/x')).rejects.toThrow('BAD_PATH')
  })

  it('3xx → REDIRECT，不跟隨', async () => {
    const err = await dcsnRequest(fake.base, 'GET', '/dcsn/redirect').catch(e => e)
    expect(err).toBeInstanceOf(DcsnHttpError)
    expect(err.code).toBe('REDIRECT')
  })

  it('回應超過 25MB → TOO_LARGE', async () => {
    const err = await dcsnRequest(fake.base, 'GET', '/dcsn/huge').catch(e => e)
    expect(err).toBeInstanceOf(DcsnHttpError)
    expect(err.code).toBe('TOO_LARGE')
  })

  it('逾時 → TIMEOUT', async () => {
    const err = await dcsnRequest(fake.base, 'GET', '/dcsn/slow', { timeoutMs: 100 }).catch(e => e)
    expect(err).toBeInstanceOf(DcsnHttpError)
    expect(err.code).toBe('TIMEOUT')
  })

  it('非 JSON 回應 json 為 null', async () => {
    const res = await dcsnRequest(fake.base, 'GET', '/dcsn/plain')
    expect(res.json).toBeNull()
    expect(res.text).toBe('hello')
  })

  it('json body 以 application/json 送出', async () => {
    await dcsnRequest(fake.base, 'POST', '/dcsn/echo', { body: { json: { a: 1 } } })
    const last = fake.calls[fake.calls.length - 1]!
    expect(last.body).toEqual({ a: 1 })
  })

  it('multipart 欄位名與檔名正確送出', async () => {
    const data = Buffer.from([1, 2, 3, 0, 255])
    await dcsnRequest(fake.base, 'POST', '/dcsn/upload', {
      body: { multipart: { field: 'file', filename: '圖.png', contentType: 'image/png', data } },
    })
    const last = fake.calls[fake.calls.length - 1]!
    const b = last.body as { contentType: string; field: string; filename: string; fileContentType: string; data: Buffer }
    expect(b.contentType).toMatch(/^multipart\/form-data; boundary=----dcsn/)
    expect(b.field).toBe('file')
    expect(b.filename).toBe('圖.png')
    expect(b.fileContentType).toBe('image/png')
    expect(Buffer.compare(b.data, data)).toBe(0)
  })

  it('沒設 TOOLS_ALLOW_PRIVATE 時連 127.0.0.1 → BLOCKED_URL', async () => {
    delete process.env.TOOLS_ALLOW_PRIVATE
    try {
      const err = await dcsnRequest(fake.base, 'GET', '/dcsn/get_login_user').catch(e => e)
      expect(err).toBeInstanceOf(DcsnHttpError)
      expect(err.code).toBe('BLOCKED_URL')
    } finally {
      process.env.TOOLS_ALLOW_PRIVATE = '1'
    }
  })

  it('連不上 → NETWORK', async () => {
    const err = await dcsnRequest('http://127.0.0.1:1', 'GET', '/dcsn/x').catch(e => e)
    expect(err).toBeInstanceOf(DcsnHttpError)
    expect(err.code).toBe('NETWORK')
  })
})

describe('fake 登入行為', () => {
  const login = (u: string, p: string) => dcsnRequest(fake.base, 'POST', '/dcsn/login', { body: { form: { username: u, password: p } } })

  it('再登入一次舊 token 失效', async () => {
    const t1 = ((await login('dev', 'pw')).json as { token: string }).token
    const t2 = ((await login('dev', 'pw')).json as { token: string }).token
    expect((await dcsnRequest(fake.base, 'GET', '/dcsn/get_login_user', { token: t1 })).status).toBe(401)
    expect((await dcsnRequest(fake.base, 'GET', '/dcsn/get_login_user', { token: t2 })).status).toBe(200)
  })

  it('連續 5 次失敗鎖 30 分鐘', async () => {
    let now = 1_000_000
    const f = await startFakeDcsn({ users: { a: { password: 'pw', role: 'x' } }, now: () => now })
    try {
      const l = (p: string) => dcsnRequest(f.base, 'POST', '/dcsn/login', { body: { form: { username: 'a', password: p } } })
      for (let i = 0; i < 5; i++) expect((await l('bad')).status).toBe(401)
      const locked = await l('bad')
      expect(locked.status).toBe(423)
      expect((locked.json as { error: string }).error).toBe('account_locked')
      expect((await l('pw')).status).toBe(423)
      now += 31 * 60_000
      expect((await l('pw')).status).toBe(200)
    } finally { await f.close() }
  })
})

import { describe, expect, it, vi } from 'vitest'
import { assertSiteId, createAiAdmin } from '../layers/ai/server/utils/aiAdmin'

const ok = (body: unknown) => ({ status: 200, json: async () => body })
const refused = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))

describe('createAiAdmin', () => {
  it('帶 Bearer token 打第一個網址', async () => {
    const fetcher = vi.fn(async () => ok({ sites: [] }))
    await createAiAdmin({ token: 't0k', urls: ['http://a', 'http://b'], fetcher })('/sites')
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0][0]).toBe('http://a/admin/v1/sites')
    expect(fetcher.mock.calls[0][1].headers.Authorization).toBe('Bearer t0k')
  })
  it('連線失敗才換第二個', async () => {
    const fetcher = vi.fn().mockImplementationOnce(refused).mockResolvedValueOnce(ok({}))
    await createAiAdmin({ token: 't', urls: ['http://a', 'http://b'], fetcher })('/sites')
    expect(fetcher.mock.calls[1][0]).toBe('http://b/admin/v1/sites')
  })
  it('HTTP 錯誤不換', async () => {
    const fetcher = vi.fn(async () => ({ status: 404, json: async () => ({ error: { code: 'not_found', message: '找不到站台' } }) }))
    await expect(createAiAdmin({ token: 't', urls: ['http://a', 'http://b'], fetcher })('/sites/x'))
      .rejects.toMatchObject({ statusCode: 404, statusMessage: 'not_found' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('兩個都連不上 → 503，訊息不含網址與 token', async () => {
    const fetcher = vi.fn(refused)
    const err: any = await createAiAdmin({ token: 'SECRET', urls: ['http://es-ai-1:9091', 'http://es-ai-2:9091'], fetcher })('/sites').catch(e => e)
    expect(err.statusCode).toBe(503)
    expect(JSON.stringify(err)).not.toMatch(/SECRET|es-ai-1|9091/)
  })
  it('逾時不換，回 504', async () => {
    const fetcher = vi.fn((_u: string, init: { signal: AbortSignal }) => new Promise<never>((_r, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))))
    await expect(createAiAdmin({ token: 't', urls: ['http://a', 'http://b'], timeoutMs: 20, fetcher })('/sites'))
      .rejects.toMatchObject({ statusCode: 504 })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('es-ai 401 → 502', async () => {
    const fetcher = vi.fn(async () => ({ status: 401, json: async () => ({}) }))
    await expect(createAiAdmin({ token: 't', urls: ['http://a'], fetcher })('/sites')).rejects.toMatchObject({ statusCode: 502 })
  })
  it('沒設 token → 503 not_configured', async () => {
    const fetcher = vi.fn(async () => ok({}))
    await expect(createAiAdmin({ token: '', urls: ['http://a'], fetcher })('/sites')).rejects.toMatchObject({ statusCode: 503, statusMessage: 'not_configured' })
    expect(fetcher).not.toHaveBeenCalled()
  })
  it('錯誤內容不是 JSON 時用預設值', async () => {
    const fetcher = vi.fn(async () => ({ status: 500, json: async () => { throw new SyntaxError('bad json') } }))
    await expect(createAiAdmin({ token: 't', urls: ['http://a'], fetcher })('/sites'))
      .rejects.toMatchObject({ statusCode: 500, statusMessage: 'ai_service_error', message: 'AI 服務回應錯誤' })
  })
  it('2xx 空內容回 undefined', async () => {
    const fetcher = vi.fn(async () => ({ status: 204, json: async () => { throw new SyntaxError('empty') } }))
    await expect(createAiAdmin({ token: 't', urls: ['http://a'], fetcher })('/sites/x', { method: 'DELETE' })).resolves.toBeUndefined()
  })
  it('query 略過 undefined、body 轉 JSON', async () => {
    const fetcher = vi.fn(async () => ok({}))
    await createAiAdmin({ token: 't', urls: ['http://a'], fetcher })('/usage', { method: 'POST', query: { from: '2026-01-01', to: undefined }, body: { a: 1 } })
    const [url, init] = fetcher.mock.calls[0] as any
    expect(url).toBe('http://a/admin/v1/usage?from=2026-01-01')
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"a":1}')
    expect(init.headers['Content-Type']).toBe('application/json')
  })
})

describe('createAiAdmin 強化', () => {
  const mk = (fetcher: any, urls = ['http://a', 'http://b']) => createAiAdmin({ token: 't', urls, fetcher })
  const httpErr = (status: number, error: unknown) => vi.fn(async () => ({ status, json: async () => ({ error }) }))
  const connErr = (code: string, type: 'cause' | 'direct' = 'cause') => () => Promise.reject(
    type === 'cause' ? Object.assign(new TypeError('fetch failed'), { cause: { code } }) : Object.assign(new Error('x'), { code }))

  it.each(['bad\ncode', 'Upper', '中文', 'x'.repeat(65), ''])('錯誤碼 %j 不合格 → ai_service_error', async (code) => {
    await expect(mk(httpErr(400, { code, message: 'm' }))('/sites')).rejects.toMatchObject({ statusCode: 400, statusMessage: 'ai_service_error' })
  })
  it('5xx 一律用固定訊息', async () => {
    await expect(mk(httpErr(500, { code: 'boom', message: 'internal es-ai-1:9091 stack' }))('/sites'))
      .rejects.toMatchObject({ statusCode: 500, statusMessage: 'boom', message: 'AI 服務回應錯誤' })
  })
  it('4xx 訊息截 200 字', async () => {
    const err: any = await mk(httpErr(400, { code: 'bad', message: 'x'.repeat(500) }))('/sites').catch(e => e)
    expect(err.message).toBe('x'.repeat(200))
  })
  it('4xx 訊息去控制字元', async () => {
    const err: any = await mk(httpErr(400, { code: 'bad', message: 'a\nb\r\tc' }))('/sites').catch(e => e)
    expect(err.message).not.toMatch(/[\u0000-\u001f]/)
    expect(err.message).toContain('a')
    await expect(mk(httpErr(400, { code: 'bad', message: '\n\n' }))('/sites')).rejects.toMatchObject({ message: 'AI 服務回應錯誤' })
  })

  it.each(['/../x', 'sites', '/sites?x=1', '/sites#a', '/sites\\x'])('拒絕路徑 %s', async (path) => {
    const fetcher = vi.fn(async () => ok({}))
    await expect(mk(fetcher)(path)).rejects.toMatchObject({ statusCode: 400, statusMessage: 'invalid_path' })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('EHOSTUNREACH 在 POST 也換備援', async () => {
    const fetcher = vi.fn().mockImplementationOnce(connErr('EHOSTUNREACH')).mockResolvedValueOnce(ok({}))
    await mk(fetcher)('/sites', { method: 'POST', body: {} })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it('ECONNRESET：GET 換備援、POST 不換', async () => {
    const f1 = vi.fn().mockImplementationOnce(connErr('ECONNRESET')).mockResolvedValueOnce(ok({}))
    await mk(f1)('/sites')
    expect(f1).toHaveBeenCalledTimes(2)
    const f2 = vi.fn(connErr('ECONNRESET'))
    await expect(mk(f2)('/sites', { method: 'POST', body: {} })).rejects.toMatchObject({ statusCode: 503, statusMessage: 'unreachable' })
    expect(f2).toHaveBeenCalledTimes(1)
  })
  it('沒有 cause 的 TypeError 不換，503', async () => {
    const f = vi.fn(() => Promise.reject(new TypeError('bad header')))
    await expect(mk(f)('/sites')).rejects.toMatchObject({ statusCode: 503, statusMessage: 'unreachable' })
    expect(f).toHaveBeenCalledTimes(1)
  })
  it('網址全空 → not_configured', async () => {
    await expect(mk(vi.fn(), [' ', ''])('/sites')).rejects.toMatchObject({ statusCode: 503, statusMessage: 'not_configured' })
  })
})

describe('assertSiteId', () => {
  it.each(['../x', 'SIT', 'a', 'x'.repeat(41), '', undefined])('拒絕 %s', (id) => {
    expect(() => assertSiteId(id as any)).toThrow()
  })
  it('接受 sit、console-test', () => {
    expect(assertSiteId('sit')).toBe('sit')
    expect(assertSiteId('console-test')).toBe('console-test')
  })
})

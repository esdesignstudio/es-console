import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { checkSite, classify, errorCodeOf, titleOf, type PageRequest } from '~~/layers/monitor/server/utils/checkSite'

const NOW = Date.parse('2026-12-31T00:00:00Z')
const pub = async () => ['93.184.216.34']
const page = (p: Partial<Awaited<ReturnType<PageRequest>>> = {}) => ({ status: 200, body: '', ...p })

describe('classify', () => {
  const ok = { httpStatus: 200, responseMs: 100, redirectCount: 0 }
  it.each([[199, 'down'], [200, 'up'], [399, 'up'], [400, 'down'], [500, 'down'], [0, 'down']])('HTTP %i → %s', (httpStatus, want) => {
    expect(classify({ ...ok, httpStatus })).toBe(want)
  })
  it.each([[{ responseMs: 3000 }, 'up'], [{ responseMs: 3001 }, 'warning'], [{ redirectCount: 2 }, 'up'], [{ redirectCount: 3 }, 'warning'], [{ tlsDaysUntilExpiry: 30 }, 'up'], [{ tlsDaysUntilExpiry: 29 }, 'warning']])('%o → %s', (p, want) => {
    expect(classify({ ...ok, ...p })).toBe(want)
  })
})

it.each([
  ['ENOTFOUND', 'DNS_FAIL'], ['EAI_AGAIN', 'DNS_FAIL'], ['ECONNREFUSED', 'CONN_REFUSED'], ['ETIMEDOUT', 'TIMEOUT'], ['EBLOCKED', 'BLOCKED_URL'],
  ['CERT_HAS_EXPIRED', 'TLS_INVALID'], ['ERR_TLS_CERT_ALTNAME_INVALID', 'TLS_INVALID'], ['DEPTH_ZERO_SELF_SIGNED_CERT', 'TLS_INVALID'], ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'TLS_INVALID'],
  ['ECONNRESET', 'NETWORK_ERROR'],
])('錯誤碼 %s → %s', (code, want) => expect(errorCodeOf(Object.assign(new Error('x'), { code }))).toBe(want))

it('titleOf 收合空白並截到 200 字', () => {
  expect(titleOf('<title lang="zh">\n 我的\n 網站 </title>')).toBe('我的 網站')
  expect(titleOf(`<title>${'a'.repeat(300)}</title>`)).toHaveLength(200)
  expect(titleOf('<p>')).toBeUndefined()
})

describe('checkSite', () => {
  it('公開網址轉到內網：記 BLOCKED_URL，不連過去', async () => {
    const request = vi.fn<PageRequest>(async () => page({ status: 302, location: 'http://10.0.0.5/admin' }))
    const r = await checkSite('https://a.test', { request, lookup: pub })
    expect(r).toMatchObject({ status: 'down', error: 'BLOCKED_URL', redirectCount: 1, httpStatus: 0 })
    expect(request).toHaveBeenCalledTimes(1)
  })
  it('DNS 查不到是 DNS_FAIL，解析到內網才是 BLOCKED_URL', async () => {
    const missing = async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }) }
    expect((await checkSite('https://a.test', { lookup: missing })).error).toBe('DNS_FAIL')
    expect((await checkSite('https://a.test', { lookup: async () => ['192.168.1.2'] })).error).toBe('BLOCKED_URL')
  })
  it('最多跟 5 次轉址', async () => {
    const request = vi.fn<PageRequest>(async () => page({ status: 301, location: '/next' }))
    const r = await checkSite('https://a.test', { request, lookup: pub })
    expect(request).toHaveBeenCalledTimes(6)
    expect(r).toMatchObject({ redirectCount: 5, httpStatus: 301, status: 'warning', finalUrl: 'https://a.test/next' })
  })
  it('憑證剩餘天數', async () => {
    const request = async () => page({ cert: { issuer: 'LE', expiresAt: new Date(NOW + 10.5 * 86_400_000) } })
    expect(await checkSite('https://a.test', { request, lookup: pub, now: () => NOW })).toMatchObject({ tlsDaysUntilExpiry: 10, tlsIssuer: 'LE', status: 'warning' })
  })
  it('總時間用完就停止跟轉址', async () => {
    let t = 0
    const request = vi.fn<PageRequest>(async () => { t += 700; return page({ status: 302, location: '/x' }) })
    expect((await checkSite('https://a.test', { request, lookup: pub, now: () => t, totalMs: 1000 })).error).toBe('TIMEOUT')
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('真的連線', () => {
  let server: Server
  let base = ''
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/go') return void res.writeHead(302, { location: '/ok' }).end()
      if (req.url === '/ok') return void res.writeHead(200, { server: 'demo' }).end(`<title>首頁</title>${'字'.repeat(60_000)}`)
      if (req.url === '/drip') { res.write('a'); const t = setInterval(() => res.write('a'), 20); res.on('close', () => clearInterval(t)) }
      if (req.url === '/mail') res.writeHead(302, { location: 'mailto:a@b.test' }).end()
      if (req.url === '/101') res.socket!.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n')
      // /hang：不回應
    })
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(() => { server.closeAllConnections(); server.close() })
  afterEach(() => vi.unstubAllEnvs())

  it('跟轉址、讀標題與 server', async () => {
    vi.stubEnv('TOOLS_ALLOW_PRIVATE', '1')
    expect(await checkSite(`${base}/go`)).toMatchObject({ status: 'up', httpStatus: 200, redirectCount: 1, title: '首頁', server: 'demo', finalUrl: `${base}/ok` })
  })
  it('沒回應、一直慢慢吐資料都算逾時', async () => {
    vi.stubEnv('TOOLS_ALLOW_PRIVATE', '1')
    expect((await checkSite(`${base}/hang`, { idleMs: 80 })).error).toBe('TIMEOUT')
    expect((await checkSite(`${base}/drip`, { idleMs: 80, totalMs: 200 })).error).toBe('TIMEOUT')
  })
  it('回 101 或轉到非 http 網址也會結束，算異常', async () => {
    vi.stubEnv('TOOLS_ALLOW_PRIVATE', '1')
    expect(await checkSite(`${base}/101`)).toMatchObject({ status: 'down', error: 'NETWORK_ERROR' })
    expect(await checkSite(`${base}/mail`)).toMatchObject({ status: 'down', error: 'NETWORK_ERROR' })
  })
  it('DNS 卡住也受總時限管', async () => {
    expect((await checkSite('https://a.test', { lookup: () => new Promise(() => {}), totalMs: 50 })).error).toBe('TIMEOUT')
  })
  it('正式環境不連本機', async () => expect((await checkSite(`${base}/ok`)).error).toBe('BLOCKED_URL'))
})

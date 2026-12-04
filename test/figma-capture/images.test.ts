import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { downloadImages } from '~~/layers/tools/server/utils/figmaCapture/images'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(16)])
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>')

let server: http.Server
let base: string
let port: number
let dir: string
let hits: string[] = []

const lookup = async (host: string) => (host === 'blocked.test' ? ['10.0.0.1'] : ['93.184.216.34'])
const sha = (u: string) => createHash('sha1').update(u).digest('hex').slice(0, 16)

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'figcap-img-'))
  server = http.createServer((req, res) => {
    hits.push(req.url || '')
    const u = req.url || ''
    if (u === '/a.png') { res.setHeader('content-type', 'image/png'); return res.end(PNG) }
    if (u === '/b.png') { res.setHeader('content-type', 'image/png'); return res.end(PNG) }
    if (u === '/nohdr.webp') { res.removeHeader('content-type'); return res.end(WEBP) }
    if (u === '/nohdr.svg') { return res.end(SVG) }
    if (u === '/redir-blocked') { res.statusCode = 302; res.setHeader('location', `http://blocked.test:${port}/secret`); return res.end() }
    if (u === '/redir-ok') { res.statusCode = 302; res.setHeader('location', '/a.png'); return res.end() }
    if (u === '/loop') { res.statusCode = 302; res.setHeader('location', '/loop'); return res.end() }
    if (u === '/404') { res.statusCode = 404; return res.end('no') }
    if (u.startsWith('/slow')) { return } // never respond
    res.statusCode = 404; res.end()
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
  base = `http://fixture.test:${port}`
})
afterAll(async () => {
  server.closeAllConnections?.()
  await new Promise(r => server.close(r))
  await rm(dir, { recursive: true, force: true })
})

const opts = (extra = {}) => ({ lookup, connectOverride: { host: '127.0.0.1' }, ...extra })

describe('downloadImages', () => {
  it('downloads a PNG, writes it to dir (created if missing) and maps key to imageId', async () => {
    const sub = join(dir, 'nested', 'x')
    const url = `${base}/a.png`
    const r = await downloadImages({ k1: url }, sub, opts())
    const id = sha(url)
    expect(r.keyToImageId).toEqual({ k1: id })
    expect(r.assets[id]).toMatchObject({ imageId: id, url, contentType: 'image/png', bytes: PNG.length, ok: true })
    expect((await readFile(join(sub, id))).equals(PNG)).toBe(true)
  })

  it('dedupes identical urls under different keys', async () => {
    hits = []
    const url = `${base}/b.png`
    const r = await downloadImages({ a: url, b: url }, dir, opts())
    expect(r.keyToImageId.a).toBe(r.keyToImageId.b)
    expect(Object.keys(r.assets)).toHaveLength(1)
    expect(hits.filter(h => h === '/b.png')).toHaveLength(1)
  })

  it('follows a safe redirect', async () => {
    const url = `${base}/redir-ok`
    const r = await downloadImages({ k: url }, dir, opts())
    expect(r.assets[sha(url)]).toMatchObject({ ok: true, contentType: 'image/png' })
  })

  it('refuses a redirect to a blocked host', async () => {
    hits = []
    const url = `${base}/redir-blocked`
    const r = await downloadImages({ k: url }, dir, opts())
    expect(r.assets[sha(url)]).toMatchObject({ ok: false, error: 'BLOCKED_URL' })
    expect(hits).not.toContain('/secret')
  })

  it('refuses a blocked initial url', async () => {
    const url = `http://blocked.test:${port}/a.png`
    const r = await downloadImages({ k: url }, dir, opts())
    expect(r.assets[sha(url)]).toMatchObject({ ok: false, error: 'BLOCKED_URL' })
  })

  it('does not let connectOverride bypass the check', async () => {
    const url = `http://169.254.169.254/latest/meta-data`
    const r = await downloadImages({ k: url }, dir, opts())
    expect(r.assets[sha(url)]).toMatchObject({ ok: false, error: 'BLOCKED_URL' })
  })

  it('stops after 5 redirects', async () => {
    const url = `${base}/loop`
    const r = await downloadImages({ k: url }, dir, opts())
    expect(r.assets[sha(url)]).toMatchObject({ ok: false, error: 'TOO_MANY_REDIRECTS' })
  })

  it('times out slow servers', async () => {
    const url = `${base}/slow`
    const r = await downloadImages({ k: url }, dir, opts({ timeoutMs: 200 }))
    expect(r.assets[sha(url)]).toMatchObject({ ok: false, error: 'TIMEOUT' })
  })

  it('marks non-2xx as failed', async () => {
    const url = `${base}/404`
    const r = await downloadImages({ k: url }, dir, opts())
    expect(r.assets[sha(url)]).toMatchObject({ ok: false, error: 'HTTP_404' })
  })

  it('sniffs content type when header is missing', async () => {
    const w = `${base}/nohdr.webp`
    const s = `${base}/nohdr.svg`
    const r = await downloadImages({ w, s }, dir, opts())
    expect(r.assets[sha(w)]?.contentType).toBe('image/webp')
    expect(r.assets[sha(s)]?.contentType).toBe('image/svg+xml')
  })

  it('enforces maxTotalBytes: later image gets TOTAL_LIMIT', async () => {
    const a = `${base}/a.png`
    const b = `${base}/b.png`
    const r = await downloadImages({ a, b }, dir, opts({ maxTotalBytes: 10 }))
    const states = [r.assets[sha(a)]!, r.assets[sha(b)]!]
    expect(states.every(s => !s.ok && s.error === 'TOTAL_LIMIT')).toBe(true)
  })

  it('allows the first image within budget, limits the second', async () => {
    const a = `${base}/a.png`
    const b = `${base}/redir-ok`
    const r = await downloadImages({ a, b }, dir, opts({ maxTotalBytes: PNG.length + 5, concurrency: 1 }))
    expect(r.assets[sha(a)]).toMatchObject({ ok: true })
    expect(r.assets[sha(b)]).toMatchObject({ ok: false, error: 'TOTAL_LIMIT' })
  })

  it('decodes base64 and percent-encoded data: urls without network', async () => {
    const b64 = `data:image/png;base64,${PNG.toString('base64')}`
    const svg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"/>')}`
    const r = await downloadImages({ b64, svg }, dir, { lookup: async () => { throw new Error('no network') } })
    expect(r.assets[sha(b64)]).toMatchObject({ ok: true, contentType: 'image/png', bytes: PNG.length })
    expect((await readFile(join(dir, sha(b64)))).equals(PNG)).toBe(true)
    expect(r.assets[sha(svg)]).toMatchObject({ ok: true, contentType: 'image/svg+xml' })
  })

  it('counts data: urls toward maxTotalBytes', async () => {
    const d = `data:image/png;base64,${PNG.toString('base64')}`
    const r = await downloadImages({ d }, dir, { maxTotalBytes: 5 })
    expect(r.assets[sha(d)]).toMatchObject({ ok: false, error: 'TOTAL_LIMIT' })
  })

  it('rejects blob: and other schemes as UNSUPPORTED_URL', async () => {
    const blob = 'blob:http://x.test/123'
    const ftp = 'ftp://x.test/a.png'
    const r = await downloadImages({ blob, ftp }, dir, opts())
    expect(r.assets[sha(blob)]).toMatchObject({ ok: false, error: 'UNSUPPORTED_URL' })
    expect(r.assets[sha(ftp)]).toMatchObject({ ok: false, error: 'UNSUPPORTED_URL' })
    await expect(stat(join(dir, sha(blob)))).rejects.toThrow()
  })

  it('shares one deadline across the whole download phase: in-flight and not-yet-started images both TIMEOUT', async () => {
    const urls = { a: `${base}/slow?1`, b: `${base}/slow?2`, c: `${base}/slow?3` }
    const started = Date.now()
    const r = await downloadImages(urls, dir, opts({ concurrency: 1, timeoutMs: 10_000, deadlineMs: 300 }))
    expect(Date.now() - started).toBeLessThan(2000)
    for (const u of Object.values(urls)) expect(r.assets[sha(u)]).toMatchObject({ ok: false, error: 'TIMEOUT' })
  })

  it('caps distinct image urls per capture: extras get TOO_MANY_IMAGES without fetching', async () => {
    hits = []
    const a = `${base}/a.png`
    const b = `${base}/b.png`
    const c = `${base}/nohdr.webp`
    const r = await downloadImages({ a, b, a2: a, c }, dir, opts({ maxImages: 2, concurrency: 1 }))
    expect(r.assets[sha(a)]).toMatchObject({ ok: true })
    expect(r.assets[sha(b)]).toMatchObject({ ok: true })
    expect(r.assets[sha(c)]).toMatchObject({ ok: false, error: 'TOO_MANY_IMAGES' })
    expect(r.keyToImageId.c).toBe(sha(c))
    expect(hits).not.toContain('/nohdr.webp')
  })
})

describe('downloadImages in production', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  it('ignores connectOverride when NODE_ENV=production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    hits = []
    const url = `${base}/a.png?prod`
    // TEST-NET-1：不會路由到任何主機；override 若生效就會連到本機 fixture server
    const r = await downloadImages({ k: url }, dir, { lookup: async () => ['192.0.2.1'], connectOverride: { host: '127.0.0.1' }, timeoutMs: 500 })
    expect(r.assets[sha(url)]?.ok).toBe(false)
    expect(hits).not.toContain('/a.png?prod')
  })
})

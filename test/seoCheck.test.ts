import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildSitemapCandidateUrls, capPageUrls, extractSitemapDirectives, fetchText, isDirectSitemapUrl, parseSitemapXml,
} from '~~/layers/tools/server/utils/seoCheck'

describe('sitemap 解析', () => {
  it('urlset 與 sitemapindex', () => {
    expect(parseSitemapXml('<urlset><url><loc> https://a.tw/x?a=1&amp;b=2 </loc></url></urlset>'))
      .toEqual({ kind: 'urlset', locs: ['https://a.tw/x?a=1&b=2'] })
    expect(parseSitemapXml('<sitemapindex><sitemap><loc>https://a.tw/s1.xml</loc></sitemap></sitemapindex>').kind).toBe('sitemapindex')
  })
  it('robots.txt 的 Sitemap 宣告與候選順序', () => {
    const declared = extractSitemapDirectives('User-agent: *\nSITEMAP: https://a.tw/sm.xml\nsitemap: https://a.tw/b.xml')
    expect(declared).toEqual(['https://a.tw/sm.xml', 'https://a.tw/b.xml'])
    expect(buildSitemapCandidateUrls(declared, 'https://a.tw/sitemap.xml')).toEqual(['https://a.tw/sm.xml', 'https://a.tw/sitemap.xml'])
  })
  it('精準 sitemap 路徑與上限', () => {
    expect(isDirectSitemapUrl('https://a.tw/site-map.XML')).toBe(true)
    expect(isDirectSitemapUrl('https://a.tw/')).toBe(false)
    expect(capPageUrls(['a', 'b', 'c'], 2)).toEqual({ pageUrls: ['a', 'b'], truncated: true })
  })
})

describe('fetchText 只連公開網路', () => {
  afterEach(() => { vi.unstubAllEnvs() })

  async function withLocalServer(fn: (port: number) => Promise<void>) {
    const server = createServer((_req, res) => { res.end('secret-internal') })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try { await fn((server.address() as AddressInfo).port) } finally { server.close() }
  }

  it('擋掉 127.0.0.1 與 localhost（回 status 0，不讀內容）', async () => {
    await withLocalServer(async (port) => {
      expect(await fetchText(`http://127.0.0.1:${port}/`)).toEqual({ ok: false, status: 0, body: '' })
      expect(await fetchText(`http://localhost:${port}/`)).toEqual({ ok: false, status: 0, body: '' })
    })
  })

  it('連線當下的 DNS 結果也檢查（publicOnlyLookup）', async () => {
    const { publicOnlyLookup } = await import('~~/layers/tools/server/utils/ssrf')
    const err = await new Promise<Error | null>((r) => publicOnlyLookup('localhost', { all: true }, (e) => r(e)))
    expect(err?.message).toBe('BLOCKED_URL')
  })

  it('TOOLS_ALLOW_PRIVATE=1（非 production）才放行本機，給開發測試用', async () => {
    vi.stubEnv('TOOLS_ALLOW_PRIVATE', '1')
    vi.stubEnv('NODE_ENV', 'test')
    await withLocalServer(async (port) => {
      expect(await fetchText(`http://127.0.0.1:${port}/`)).toEqual({ ok: true, status: 200, body: 'secret-internal' })
    })
  })
})

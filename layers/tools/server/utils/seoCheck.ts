import { request as httpsRequest } from 'https'
import { request as httpRequest } from 'http'
import {
  countH1Tags,
  extractTitle,
  extractMetaDescription,
  extractCanonicalHref,
  extractHtmlLang,
  extractOgValues,
  extractFaviconHref,
  extractJsonLdBlocks,
  hasFavicon,
  hasAnalyticsTag,
} from './htmlMeta'
import {
  summarizeJsonLd,
  EMPTY_STRUCTURED_DATA,
  type StructuredDataSummary,
} from './structuredData'
import { assertPublicUrl, publicOnlyLookup } from './ssrf'

const TIMEOUT_MS = 10_000
const MAX_REDIRECTS = 5
const MAX_BYTES = 3 * 1024 * 1024 // 3MB，足夠涵蓋一般頁面全文
const USER_AGENT = 'ES-Console-SEO-Check-Bot/1.0 (+contact@e-s.tw)'
const MAX_SITEMAP_DEPTH = 5

export const MAX_CRAWL_PAGES = 500

export function capPageUrls(urls: string[], max: number): { pageUrls: string[]; truncated: boolean } {
  if (urls.length <= max) return { pageUrls: urls, truncated: false }
  return { pageUrls: urls.slice(0, max), truncated: true }
}

export type RuleStatus = 'pass' | 'warn' | 'fail'

export interface PageRuleResults {
  h1: RuleStatus
  title: RuleStatus
  metaDescription: RuleStatus
  canonical: RuleStatus
  htmlLang: RuleStatus
  openGraph: RuleStatus
  favicon: RuleStatus
  analytics: RuleStatus
}

export type PageRuleReasons = Partial<Record<keyof PageRuleResults, string>>

/** 頁面實際抓到的 meta 內容，給前端畫 Google 搜尋結果／社群分享卡預覽用。 */
export interface PagePreviewMeta {
  title: string
  description: string
  canonical: string
  faviconUrl: string
  ogTitle: string
  ogDescription: string
  ogImage: string
  ogSiteName: string
  ogUrl: string
  ogType: string
  structuredData: StructuredDataSummary
}

/** 每次都建新的物件——裡面有陣列，共用同一份實例會讓不同頁面的結果互相牽連。 */
export function emptyPreviewMeta(): PagePreviewMeta {
  return {
    title: '',
    description: '',
    canonical: '',
    faviconUrl: '',
    ogTitle: '',
    ogDescription: '',
    ogImage: '',
    ogSiteName: '',
    ogUrl: '',
    ogType: '',
    structuredData: { ...EMPTY_STRUCTURED_DATA, blocks: [], breadcrumb: [] },
  }
}

export interface PageCheckResult {
  url: string
  fetchOk: boolean
  rawTitle: string
  rules: PageRuleResults
  reasons: PageRuleReasons
  preview: PagePreviewMeta
}

export interface SeoReport {
  sitemapUrl: string
  totalPages: number
  robotsOk: boolean
  robotsStatus: number
  ruleSummary: Record<keyof PageRuleResults, number>
  pages: PageCheckResult[]
}

export interface SitemapCollectResult {
  ok: boolean
  status: number
  urls: string[]
}

function singleTextRequest(url: string): Promise<{ status: number; location?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url)
    const isHttps = u.protocol === 'https:'
    const req = (isHttps ? httpsRequest : httpRequest)({
      method: 'GET',
      hostname: u.hostname,
      port: u.port || (isHttps ? 443 : 80),
      path: u.pathname + u.search,
      headers: {
        'User-Agent': USER_AGENT,
        'Accept': 'text/html,application/xml,*/*;q=0.8',
      },
      timeout: TIMEOUT_MS,
      lookup: publicOnlyLookup as never,
    }, (res) => {
      let body = ''
      res.on('data', (chunk: Buffer) => {
        if (body.length < MAX_BYTES) body += chunk.toString('utf8', 0, MAX_BYTES - body.length)
      })
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          location: (res.headers.location as string) || undefined,
          body,
        })
      })
      res.on('error', reject)
    })
    req.on('timeout', () => { req.destroy(new Error('TIMEOUT')) })
    req.on('error', reject)
    req.end()
  })
}

/** 對外通用文字抓取（sitemap / robots.txt / 頁面 HTML 共用），自動處理轉址；只連公開網路（見 ssrf.ts）。 */
export async function fetchText(rawUrl: string): Promise<{ ok: boolean; status: number; body: string }> {
  let currentUrl = rawUrl
  let redirectCount = 0
  try {
    while (true) {
      // 每一跳（含轉址目的地）都要是公開網址；被擋就跟連線失敗一樣回 status 0。
      await assertPublicUrl(currentUrl)
      const res = await singleTextRequest(currentUrl)
      if (res.status >= 300 && res.status < 400 && res.location && redirectCount < MAX_REDIRECTS) {
        redirectCount++
        currentUrl = new URL(res.location, currentUrl).toString()
        continue
      }
      return { ok: res.status >= 200 && res.status < 300, status: res.status, body: res.body }
    }
  } catch {
    return { ok: false, status: 0, body: '' }
  }
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, '&')
}

export function parseSitemapXml(xml: string): { kind: 'urlset' | 'sitemapindex' | 'unknown'; locs: string[] } {
  const locs = Array.from(xml.matchAll(/<loc>\s*([^<\s][^<]*?)\s*<\/loc>/gi)).map((m) => decodeXmlEntities((m[1] ?? '').trim()))
  const kind = /<sitemapindex[\s>]/i.test(xml)
    ? 'sitemapindex'
    : /<urlset[\s>]/i.test(xml)
      ? 'urlset'
      : 'unknown'
  return { kind, locs }
}

async function expandSitemap(
  sitemapUrl: string,
  xmlBody: string,
  depth: number,
  visited: Set<string>,
): Promise<string[]> {
  visited.add(sitemapUrl)
  const parsed = parseSitemapXml(xmlBody)
  if (parsed.kind !== 'sitemapindex') return parsed.locs
  if (depth >= MAX_SITEMAP_DEPTH) return []

  const results: string[] = []
  for (const childUrl of parsed.locs) {
    if (visited.has(childUrl)) continue
    const childRes = await fetchText(childUrl)
    if (!childRes.ok) continue
    const childUrls = await expandSitemap(childUrl, childRes.body, depth + 1, visited)
    results.push(...childUrls)
  }
  return results
}

/** 解析 robots.txt 內的 Sitemap: 宣告（不區分大小寫），依出現順序回傳所有宣告的網址。 */
export function extractSitemapDirectives(robotsTxt: string): string[] {
  const urls: string[] = []
  for (const line of robotsTxt.split(/\r?\n/)) {
    const m = /^\s*sitemap\s*:\s*(\S+)\s*$/i.exec(line)
    if (m?.[1]) urls.push(m[1])
  }
  return urls
}

/**
 * 依優先順序組出要嘗試的 sitemap 候選網址：robots.txt 宣告的第一筆優先，
 * 慣例路徑 <網址>/sitemap.xml 當 fallback（宣告的路徑失效時還有得試）。
 * 兩者相同時去重，避免重複嘗試同一個網址。
 */
export function buildSitemapCandidateUrls(declaredSitemaps: string[], fallbackUrl: string): string[] {
  return [...new Set([...declaredSitemaps.slice(0, 1), fallbackUrl])]
}

/** 判斷使用者輸入的是不是「精準的 sitemap 檔案路徑」（以 .xml 結尾），是的話就不用再猜測位置。 */
export function isDirectSitemapUrl(rawUrl: string): boolean {
  try {
    return /\.xml$/i.test(new URL(rawUrl).pathname)
  } catch {
    return false
  }
}

/** 抓取 sitemap.xml 並展開（若是 sitemap index）成完整頁面網址清單。 */
export async function collectSitemapUrls(sitemapUrl: string): Promise<SitemapCollectResult> {
  const res = await fetchText(sitemapUrl)
  if (!res.ok) return { ok: false, status: res.status, urls: [] }
  const urls = await expandSitemap(sitemapUrl, res.body, 0, new Set())
  return { ok: true, status: res.status, urls: [...new Set(urls)] }
}

function normalizeUrlForCompare(u: string): string {
  try {
    const parsed = new URL(u)
    // 只對 pathname 做去尾斜線正規化；query string 與 hash 必須保留並納入比較，
    // 否則像 ?id=5 vs ?id=9 這種 canonical 指錯目標的情況會被誤判為 pass。
    let path = parsed.pathname
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1)
    return parsed.origin + path + parsed.search + parsed.hash
  } catch {
    return u
  }
}

/** 把 HTML 內的相對路徑解析成絕對網址；解析不了就回空字串（預覽端才不會拿到破網址）。 */
function resolveUrl(href: string, base: string): string {
  if (!href) return ''
  try {
    return new URL(href, base).toString()
  } catch {
    return ''
  }
}

/** 檢查單一頁面（不含跨頁的重複標題判斷，那個在 buildReport 統一處理）。 */
export async function checkPage(url: string): Promise<PageCheckResult> {
  const res = await fetchText(url)
  if (!res.ok) {
    const reason = `頁面無法讀取（HTTP ${res.status || '逾時/連線失敗'}）`
    return {
      url,
      fetchOk: false,
      rawTitle: '',
      rules: {
        h1: 'fail', title: 'fail', metaDescription: 'fail', canonical: 'fail',
        htmlLang: 'fail', openGraph: 'fail', favicon: 'fail', analytics: 'fail',
      },
      reasons: {
        h1: reason, title: reason, metaDescription: reason, canonical: reason,
        htmlLang: reason, openGraph: reason, favicon: reason, analytics: reason,
      },
      preview: emptyPreviewMeta(),
    }
  }

  const html = res.body
  const rawTitle = extractTitle(html)
  const reasons: PageRuleReasons = {}

  const h1Count = countH1Tags(html)
  const h1Status: RuleStatus = h1Count === 1 ? 'pass' : 'fail'
  if (h1Status === 'fail') {
    reasons.h1 = h1Count === 0 ? '頁面中找不到 <h1> 標籤' : `頁面中有 ${h1Count} 個 <h1> 標籤，應該只有 1 個`
  }

  let titleStatus: RuleStatus = 'pass'
  if (!rawTitle) {
    titleStatus = 'fail'
    reasons.title = '缺少 <title> 標籤或內容為空'
  } else if (rawTitle.length < 10 || rawTitle.length > 60) {
    titleStatus = 'warn'
    reasons.title = `標題長度為 ${rawTitle.length} 字元，建議介於 10-60 字元之間`
  }

  const metaDescription = extractMetaDescription(html)
  const metaDescriptionStatus: RuleStatus = metaDescription ? 'pass' : 'fail'
  if (metaDescriptionStatus === 'fail') reasons.metaDescription = '缺少 meta description 標籤或內容為空'

  const canonicalHref = extractCanonicalHref(html)
  let canonicalStatus: RuleStatus = 'fail'
  if (!canonicalHref) {
    reasons.canonical = '缺少 canonical 標籤'
  } else {
    try {
      const resolved = new URL(canonicalHref, url).toString()
      canonicalStatus = normalizeUrlForCompare(resolved) === normalizeUrlForCompare(url) ? 'pass' : 'fail'
      if (canonicalStatus === 'fail') reasons.canonical = `canonical 指向 ${resolved}，與本頁網址不符`
    } catch {
      canonicalStatus = 'fail'
      reasons.canonical = `canonical 網址格式不正確：${canonicalHref}`
    }
  }

  const htmlLang = extractHtmlLang(html)
  const htmlLangStatus: RuleStatus = htmlLang ? 'pass' : 'fail'
  if (htmlLangStatus === 'fail') reasons.htmlLang = '<html> 標籤缺少 lang 屬性'

  const og = extractOgValues(html)
  const openGraphStatus: RuleStatus = og.title && og.description && og.image ? 'pass' : 'fail'
  if (openGraphStatus === 'fail') {
    const missing = [
      !og.title && 'og:title',
      !og.description && 'og:description',
      !og.image && 'og:image',
    ].filter(Boolean)
    reasons.openGraph = `缺少 ${missing.join('、')}`
  }

  const faviconHref = extractFaviconHref(html)
  const faviconStatus: RuleStatus = hasFavicon(html) ? 'pass' : 'fail'
  if (faviconStatus === 'fail') reasons.favicon = '找不到 favicon 的 <link rel="icon"> 標籤'

  const analyticsStatus: RuleStatus = hasAnalyticsTag(html) ? 'pass' : 'fail'
  if (analyticsStatus === 'fail') reasons.analytics = '未偵測到 GA / GTM 追蹤碼'

  return {
    url,
    fetchOk: true,
    rawTitle,
    rules: {
      h1: h1Status,
      title: titleStatus,
      metaDescription: metaDescriptionStatus,
      canonical: canonicalStatus,
      htmlLang: htmlLangStatus,
      openGraph: openGraphStatus,
      favicon: faviconStatus,
      analytics: analyticsStatus,
    },
    reasons,
    preview: {
      title: rawTitle,
      description: metaDescription,
      canonical: resolveUrl(canonicalHref, url),
      // favicon 沒宣告時退回慣例路徑 /favicon.ico——瀏覽器本來就會這樣找，
      // 預覽卡片跟著這個行為，才不會明明看得到 favicon 卻在預覽裡空白。
      faviconUrl: resolveUrl(faviconHref, url) || resolveUrl('/favicon.ico', url),
      ogTitle: og.title,
      ogDescription: og.description,
      ogImage: resolveUrl(og.image, url),
      ogSiteName: og.siteName,
      ogUrl: og.url,
      ogType: og.type,
      structuredData: summarizeJsonLd(extractJsonLdBlocks(html)),
    },
  }
}

/** 固定併發數的 worker pool，依序保留輸入順序回傳結果。 */
export async function runConcurrent<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let nextIndex = 0

  async function runOne() {
    while (nextIndex < items.length) {
      const current = nextIndex++
      results[current] = await worker(items[current] as T, current)
    }
  }

  const workerCount = Math.min(limit, items.length)
  await Promise.all(Array.from({ length: workerCount }, () => runOne()))
  return results
}

function applyDuplicateTitleWarnings(pages: PageCheckResult[]): void {
  const counts = new Map<string, number>()
  for (const p of pages) {
    if (!p.rawTitle) continue
    counts.set(p.rawTitle, (counts.get(p.rawTitle) ?? 0) + 1)
  }
  for (const p of pages) {
    if (p.rules.title === 'fail') continue
    const dupCount = p.rawTitle ? (counts.get(p.rawTitle) ?? 0) : 0
    if (dupCount >= 2) {
      p.rules.title = 'warn'
      p.reasons.title = `此標題與其他 ${dupCount - 1} 個頁面重複`
    }
  }
}

const RULE_KEYS: (keyof PageRuleResults)[] = [
  'h1', 'title', 'metaDescription', 'canonical', 'htmlLang', 'openGraph', 'favicon', 'analytics',
]

export function buildReport(
  sitemapUrl: string,
  robotsOk: boolean,
  robotsStatus: number,
  pages: PageCheckResult[],
): SeoReport {
  applyDuplicateTitleWarnings(pages)

  const ruleSummary = {} as Record<keyof PageRuleResults, number>
  for (const key of RULE_KEYS) {
    ruleSummary[key] = pages.filter((p) => p.rules[key] === 'fail').length
  }

  return {
    sitemapUrl,
    totalPages: pages.length,
    robotsOk,
    robotsStatus,
    ruleSummary,
    pages,
  }
}

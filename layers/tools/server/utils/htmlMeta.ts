/** 從單一標籤字串取出某屬性的值（不管雙引號/單引號、屬性順序）。 */
function attrValue(tag: string, attr: string): string | undefined {
  const re = new RegExp(attr + '\\s*=\\s*("([^"]*)"|\'([^\']*)\')', 'i')
  const m = re.exec(tag)
  if (!m) return undefined
  return m[2] !== undefined ? m[2] : m[3]
}

export function countH1Tags(html: string): number {
  const matches = html.match(/<h1[\s>]/gi)
  return matches ? matches.length : 0
}

export function extractTitle(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  if (!m) return ''
  return (m[1] ?? '').trim().replace(/\s+/g, ' ')
}

export function extractMetaDescription(html: string): string {
  const metaTags = html.match(/<meta\b[^>]*>/gi) || []
  for (const tag of metaTags) {
    const name = attrValue(tag, 'name')
    if (name && name.toLowerCase() === 'description') {
      return (attrValue(tag, 'content') || '').trim()
    }
  }
  return ''
}

export function extractCanonicalHref(html: string): string {
  const linkTags = html.match(/<link\b[^>]*>/gi) || []
  for (const tag of linkTags) {
    const rel = attrValue(tag, 'rel')
    if (rel && rel.toLowerCase().split(/\s+/).includes('canonical')) {
      return (attrValue(tag, 'href') || '').trim()
    }
  }
  return ''
}

export function extractHtmlLang(html: string): string {
  const m = /<html\b[^>]*>/i.exec(html)
  if (!m) return ''
  return (attrValue(m[0], 'lang') || '').trim()
}

/**
 * 把所有 <meta> 的 property/name → content 收成一張表（key 一律小寫）。
 * 同名標籤以第一個出現的為準，跟 Facebook / Google 的取用行為一致。
 */
export function extractMetaContentMap(html: string): Record<string, string> {
  const metaTags = html.match(/<meta\b[^>]*>/gi) || []
  const map: Record<string, string> = {}
  for (const tag of metaTags) {
    const property = attrValue(tag, 'property') || attrValue(tag, 'name')
    const content = attrValue(tag, 'content')
    if (!property || !content) continue
    const key = property.toLowerCase()
    if (map[key] === undefined) map[key] = content.trim()
  }
  return map
}

export interface OgValues {
  title: string
  description: string
  image: string
  siteName: string
  url: string
  type: string
}

/** 取出 Open Graph 標籤的實際內容（給預覽用；規則檢查只看有沒有值）。 */
export function extractOgValues(html: string): OgValues {
  const meta = extractMetaContentMap(html)
  return {
    title: meta['og:title'] || '',
    description: meta['og:description'] || '',
    image: meta['og:image'] || meta['og:image:url'] || '',
    siteName: meta['og:site_name'] || '',
    url: meta['og:url'] || '',
    type: meta['og:type'] || '',
  }
}

export function extractOgTags(html: string): { title: boolean; description: boolean; image: boolean } {
  const og = extractOgValues(html)
  return {
    title: Boolean(og.title),
    description: Boolean(og.description),
    image: Boolean(og.image),
  }
}

/** 取出 favicon 的 href（優先一般 icon，沒有才退而用 apple-touch-icon）。 */
export function extractFaviconHref(html: string): string {
  const linkTags = html.match(/<link\b[^>]*>/gi) || []
  let appleTouchHref = ''
  for (const tag of linkTags) {
    const tokens = (attrValue(tag, 'rel') || '').toLowerCase().split(/\s+/)
    const href = (attrValue(tag, 'href') || '').trim()
    if (!href) continue
    if (tokens.includes('icon')) return href
    if (!appleTouchHref && tokens.includes('apple-touch-icon')) appleTouchHref = href
  }
  return appleTouchHref
}

export function hasFavicon(html: string): boolean {
  const linkTags = html.match(/<link\b[^>]*>/gi) || []
  return linkTags.some((tag) => {
    const rel = (attrValue(tag, 'rel') || '').toLowerCase()
    const tokens = rel.split(/\s+/)
    return tokens.includes('icon') || tokens.includes('apple-touch-icon')
  })
}

/**
 * 抽出所有 <script type="application/ld+json"> 的內容（原始文字，不解析）。
 * type 屬性允許帶參數或大小寫不同（例如 `application/ld+json; charset=utf-8`），所以不做等值比對。
 */
export function extractJsonLdBlocks(html: string): string[] {
  const blocks: string[] = []
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    const type = attrValue(m[1] ?? '', 'type') || ''
    if (!/application\/ld\+json/i.test(type)) continue
    const content = (m[2] ?? '').trim()
    if (content) blocks.push(content)
  }
  return blocks
}

export function hasAnalyticsTag(html: string): boolean {
  return /googletagmanager\.com\/(gtm\.js|gtag\/js)|gtag\(|\bGTM-[A-Z0-9]{4,}\b|\bG-[A-Z0-9]{8,}\b/.test(html)
}

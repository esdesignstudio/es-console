import type { RawNode } from '~~/layers/tools/shared/figma-capture/types'

const SEMANTIC_TAGS = new Set([
  'header', 'nav', 'main', 'section', 'article', 'aside', 'footer', 'button', 'a',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'form', 'input', 'label',
  'img', 'video', 'iframe', 'svg',
])

const UTILITY_RE = /^(-?(m|p)[trblxy]?|w|h|min-w|max-w|min-h|max-h|gap|space-[xy]|text|font|leading|tracking|bg|border|rounded|shadow|flex|grid|col|row|items|justify|self|place|order|z|top|left|right|bottom|inset|opacity|overflow|hidden|block|inline|relative|absolute|fixed|sticky|container|mx-auto)(-|$)/
const HASH_RE = /[_-][a-zA-Z0-9]{5,}$/

/** 有意義的 class：排除 utility、scoped、hash 片段與 Swiper 狀態 class。 */
export function isMeaningfulClass(c: string): boolean {
  if (!c) return false
  if (/[:[/]/.test(c)) return false
  if (c.startsWith('data-v-')) return false
  if (UTILITY_RE.test(c)) return false
  if (HASH_RE.test(c) && /\d/.test(c)) return false
  if (c.startsWith('swiper-slide-')) return false
  return true
}

export function layerName(n: RawNode): string {
  const dn = n.dataName?.trim()
  if (dn) return Array.from(dn).slice(0, 40).join('')
  const cls = n.classList.find(isMeaningfulClass)
  if (SEMANTIC_TAGS.has(n.tag)) return cls ? `${n.tag}.${cls}` : n.tag
  if (cls) return cls
  if (n.elId) return `#${n.elId}`
  const chars = n.text?.characters.trim()
  if (chars) return Array.from(chars).slice(0, 20).join('')
  return 'div'
}

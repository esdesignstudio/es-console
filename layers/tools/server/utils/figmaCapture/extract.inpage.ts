/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import type { FontUse, MotionInfo, RawNode, ViewportKey } from '~~/layers/tools/shared/figma-capture/types'

/**
 * 這個檔案的三個函式都以 `page.evaluate(fn, ...)` 序列化後在瀏覽器頁面內執行：
 * 函式本體必須自足（不能引用模組內其他東西），輔助函式一律宣告在函式內。
 */

/** 頁內圖片網址超過上限時節點拿到的 key（extractInPage 內寫的是同一個字面值）。 */
export const OVERFLOW_IMAGE_KEY = 'overflow:too-many-images'

export interface InPageExtract {
  root: RawNode
  fonts: FontUse[]
  pageHeight: number
  pageBackground: string
  /** { 臨時 key: 絕對 URL }；RawNode.image.imageId / backgroundImageIds 填的是臨時 key */
  imageUrls: Record<string, string>
  gsapTweens?: { targets: string[]; vars: Record<string, unknown> }[]
}

/** 記下每個元素的 animation / transition / 動畫屬性；key = 元素 path。須在凍結動畫前呼叫。 */
export function collectMotionInPage(): Record<string, MotionInfo> {
  const ATTR_RE = /^data-(aos|scroll|animate|sal)/

  function elementChildren(el: Element): Element[] {
    return Array.from(el.children).filter(c => !c.hasAttribute('data-figma-pseudo'))
  }
  function pathOf(el: Element): string {
    const parts: string[] = []
    let cur: Element | null = el
    while (cur && cur !== document.body && cur.parentElement) {
      const idx = elementChildren(cur.parentElement).indexOf(cur) + 1
      parts.unshift(`${cur.tagName.toLowerCase()}:nth-child(${idx})`)
      cur = cur.parentElement
    }
    parts.unshift('body')
    return parts.join('>')
  }
  function list(v: string): string[] {
    // 逗號分隔，但 cubic-bezier(…) / steps(…) 內的逗號不算
    const out: string[] = []
    let depth = 0
    let buf = ''
    for (const ch of v) {
      if (ch === '(') depth++
      else if (ch === ')') depth--
      if (ch === ',' && depth === 0) { out.push(buf.trim()); buf = '' } else buf += ch
    }
    out.push(buf.trim())
    return out
  }
  const pick = (arr: string[], i: number) => arr[i % arr.length] ?? ''
  const isZero = (t: string) => parseFloat(t) === 0

  const out: Record<string, MotionInfo> = {}
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    if (el.hasAttribute('data-figma-pseudo')) continue
    const cs = getComputedStyle(el)

    const animations: MotionInfo['animations'] = []
    const names = list(cs.getPropertyValue('animation-name'))
    if (!(names.length === 1 && names[0] === 'none')) {
      const dur = list(cs.getPropertyValue('animation-duration'))
      const delay = list(cs.getPropertyValue('animation-delay'))
      const easing = list(cs.getPropertyValue('animation-timing-function'))
      const iter = list(cs.getPropertyValue('animation-iteration-count'))
      const fill = list(cs.getPropertyValue('animation-fill-mode'))
      names.forEach((name, i) => {
        if (name === 'none') return
        animations.push({
          name, duration: pick(dur, i), delay: pick(delay, i), easing: pick(easing, i),
          iterationCount: pick(iter, i), fillMode: pick(fill, i),
        })
      })
    }

    const transitions: MotionInfo['transitions'] = []
    const props = list(cs.getPropertyValue('transition-property'))
    const tDur = list(cs.getPropertyValue('transition-duration'))
    const tDelay = list(cs.getPropertyValue('transition-delay'))
    const tEasing = list(cs.getPropertyValue('transition-timing-function'))
    props.forEach((property, i) => {
      const duration = pick(tDur, i)
      const delay = pick(tDelay, i)
      if (property === 'none' || (isZero(duration) && isZero(delay))) return
      transitions.push({ property, duration, delay, easing: pick(tEasing, i) })
    })

    const attrs: Record<string, string> = {}
    for (const a of Array.from(el.attributes)) if (ATTR_RE.test(a.name)) attrs[a.name] = a.value

    if (animations.length || transitions.length || Object.keys(attrs).length) {
      out[pathOf(el)] = { animations, transitions, attrs }
    }
  }
  return out
}

/** 收集所有可讀樣式表中的 @keyframes：名稱 → 規則 cssText（跨網域讀不到 cssRules 的略過）。 */
export function collectKeyframesInPage(): Record<string, string> {
  const out: Record<string, string> = {}
  function visit(rules: CSSRuleList) {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSKeyframesRule) out[rule.name] = rule.cssText
      else if (rule instanceof CSSGroupingRule) visit(rule.cssRules)   // @media / @supports / @layer 內的
    }
  }
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList
    try { rules = sheet.cssRules } catch { continue }
    visit(rules)
  }
  return out
}

/** 非無限的動畫直接跳到結束；無限的暫停在第 0 格；之後停用所有 transition。 */
export function freezeAnimationsInPage(): void {
  for (const anim of document.getAnimations()) {
    try {
      const iterations = anim.effect?.getTiming().iterations
      if (iterations === Infinity) {
        anim.pause()
        anim.currentTime = 0
      } else {
        anim.finish()
      }
    } catch {
      // 個別動畫失敗就照當下狀態擷取
    }
  }
  const style = document.createElement('style')
  style.setAttribute('data-figma-freeze', '')
  style.textContent = '*,*::before,*::after{transition:none!important;caret-color:transparent!important}'
  document.head.appendChild(style)
  // JS 動畫（GSAP、WebGL）靠 requestAnimationFrame 一直重畫；sidecar 沒有 GPU，WebGL 迴圈會吃光 CPU，
  // 讓後面的讀 DOM、截圖、讀 canvas 慢到逾時。停掉迴圈，畫面停在最後一格（canvas 有保留 drawing buffer）。
  window.requestAnimationFrame = () => 0
}

/** 走訪 document.body，輸出 RawNode 樹與頁面資訊。 */
export function extractInPage(opts: { viewport: ViewportKey }): InPageExtract {
  void opts.viewport

  const STYLE_KEYS = [
    'display', 'position', 'float', 'visibility', 'opacity', 'overflow', 'overflow-x', 'overflow-y',
    'z-index', 'transform', 'transform-origin',
    'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'align-content', 'align-self',
    'flex-grow', 'flex-shrink', 'flex-basis', 'order', 'row-gap', 'column-gap',
    'grid-template-columns', 'grid-template-rows', 'grid-auto-flow', 'grid-column', 'grid-row',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
    'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
    'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
    'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat',
    'box-shadow',
    'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
    'text-align', 'text-transform', 'text-decoration-line', 'text-decoration-color', 'text-decoration-style',
    'white-space', 'object-fit', 'object-position', 'cursor',
  ]
  const TEXT_KEYS = [
    'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
    'text-transform', 'text-decoration-line', 'text-decoration-color', 'text-decoration-style',
    'background-clip', '-webkit-background-clip', 'background-image',
  ]
  const TEXT_NODE_KEYS = TEXT_KEYS.concat(['text-align', 'white-space', 'visibility'])
  const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'link', 'meta', 'source', 'track', 'head', 'title'])
  const REPLACED = new Set(['img', 'svg', 'video', 'audio', 'iframe', 'canvas', 'input', 'textarea', 'select', 'object', 'embed', 'picture', 'math'])
  const sx = window.scrollX
  const sy = window.scrollY
  let nextId = 1

  // ---- 共用小工具 ----
  function elementChildren(el: Element): Element[] {
    return Array.from(el.children).filter(c => !c.hasAttribute('data-figma-pseudo'))
  }
  const pathCache = new Map<Element, string>()
  function pathOf(el: Element): string {
    const hit = pathCache.get(el)
    if (hit) return hit
    let p: string
    if (el === document.body || !el.parentElement) p = 'body'
    else {
      const idx = elementChildren(el.parentElement).indexOf(el) + 1
      p = `${pathOf(el.parentElement)}>${el.tagName.toLowerCase()}:nth-child(${idx})`
    }
    pathCache.set(el, p)
    return p
  }
  function pick(cs: CSSStyleDeclaration, keys: string[]): Record<string, string> {
    const out: Record<string, string> = {}
    for (const k of keys) {
      const v = cs.getPropertyValue(k)
      // data: URL 的 base64 不進樣式（圖片本體走 imageUrls）
      out[k] = v.includes('data:') ? v.replace(/url\(\s*(['"]?)data:.*?\1\s*\)/g, 'url(data:…)') : v
    }
    return out
  }
  function pageRect(r: DOMRect) {
    return { x: r.left + sx, y: r.top + sy, width: r.width, height: r.height }
  }
  function transparent(color: string): boolean {
    if (!color || color === 'transparent') return true
    const m = color.match(/rgba?\(([^)]+)\)/)
    if (!m) return false
    const parts = m[1]!.split(/[\s,/]+/).filter(Boolean)
    return parts.length === 4 && parseFloat(parts[3]!) === 0
  }
  function hasBox(cs: CSSStyleDeclaration): boolean {
    // background-clip: text 的背景只畫在字上（漸層字），不算框
    if (cs.backgroundClip === 'text' || cs.getPropertyValue('-webkit-background-clip') === 'text') {
      for (const d of ['top', 'right', 'bottom', 'left']) {
        if (parseFloat(cs.getPropertyValue(`border-${d}-width`)) > 0) return true
      }
      return !!cs.boxShadow && cs.boxShadow !== 'none'
    }
    if (!transparent(cs.backgroundColor)) return true
    if (cs.backgroundImage && cs.backgroundImage !== 'none') return true
    for (const d of ['top', 'right', 'bottom', 'left']) {
      if (parseFloat(cs.getPropertyValue(`border-${d}-width`)) > 0) return true
    }
    return !!cs.boxShadow && cs.boxShadow !== 'none'
  }
  function hasPadding(cs: CSSStyleDeclaration): boolean {
    for (const d of ['top', 'right', 'bottom', 'left']) {
      if (parseFloat(cs.getPropertyValue(`padding-${d}`)) !== 0) return true
    }
    return false
  }
  /**
   * inline SVG 輸出成 Figma 能還原的樣子：
   * - 形狀的 fill / stroke / 透明度改用 CSS 算出的值（屬性寫死的顏色常被樣式表蓋掉，例如 teamt5 箭頭 #323232 → 白）
   * - 根節點的 CSS transform 轉成 SVG 內部 <g transform>（Figma 匯入 SVG 不讀 CSS）
   * - width / height 換成 px（em、% Figma 讀不懂）
   */
  function serializeSvg(el: SVGSVGElement, cs: CSSStyleDeclaration): string {
    const clone = el.cloneNode(true) as SVGSVGElement
    const SHAPES = new Set(['path', 'circle', 'rect', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'use'])
    const SKIP_INSIDE = 'defs, clipPath, mask, pattern, marker, symbol, linearGradient, radialGradient, filter'
    const src = Array.from(el.querySelectorAll('*'))
    const dst = Array.from(clone.querySelectorAll('*'))
    const paint = (v: string) => v.replace(/url\((["']?)[^#)]*(#[^)"']+)\1\)/, 'url($2)')
    src.forEach((s, i) => {
      const d = dst[i]
      if (!d || !SHAPES.has(s.tagName) || s.closest(SKIP_INSIDE)) return
      const scs = getComputedStyle(s)
      if (scs.display === 'none' || scs.visibility === 'hidden') { d.setAttribute('display', 'none'); return }
      d.setAttribute('fill', paint(scs.fill))
      d.setAttribute('stroke', paint(scs.stroke))
      for (const k of ['stroke-width', 'fill-opacity', 'stroke-opacity', 'opacity', 'stroke-linecap', 'stroke-linejoin']) {
        const v = scs.getPropertyValue(k)
        if (v) d.setAttribute(k, v)
      }
    })
    const w = parseFloat(cs.width)
    const h = parseFloat(cs.height)
    if (w > 0) clone.setAttribute('width', String(Math.round(w * 100) / 100))
    if (h > 0) clone.setAttribute('height', String(Math.round(h * 100) / 100))
    const m = cs.transform.match(/^matrix\(([^)]+)\)$/)
    clone.style.removeProperty('transform')
    if (!clone.getAttribute('style')) clone.removeAttribute('style')
    if (m) {
      const [a, b, c, dd] = m[1]!.split(',').map(Number)
      const vb = el.viewBox.baseVal
      const cx = vb && vb.width ? vb.x + vb.width / 2 : (w || 0) / 2
      const cy = vb && vb.height ? vb.y + vb.height / 2 : (h || 0) / 2
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g')
      g.setAttribute('transform', `translate(${cx} ${cy}) matrix(${a} ${b} ${c} ${dd} 0 0) translate(${-cx} ${-cy})`)
      for (const child of Array.from(clone.childNodes)) {
        if (child instanceof Element && child.tagName === 'defs') continue
        g.appendChild(child)
      }
      clone.appendChild(g)
    }
    return clone.outerHTML.replace(/currentColor/gi, cs.color)
  }

  const preserves = (ws: string) => ws === 'pre' || ws === 'pre-wrap' || ws === 'pre-line' || ws === 'break-spaces'
  const collapseText = (s: string, ws: string) => (preserves(ws) ? s : s.replace(/\s+/g, ' ')).trim()

  // ---- 圖片 URL ----
  // 每個 viewport 最多收 1500 個不同網址；之後的都對到 OVERFLOW_IMAGE_KEY（字面值必須一致，這個函式會被序列化進頁面）
  const MAX_IMAGE_URLS = 1500
  const imageUrls: Record<string, string> = {}
  const keyByUrl = new Map<string, string>()
  function imageKey(url: string): string {
    const abs = new URL(url, document.baseURI).href
    let k = keyByUrl.get(abs)
    if (!k) {
      if (keyByUrl.size >= MAX_IMAGE_URLS) return 'overflow:too-many-images'
      k = `u${keyByUrl.size + 1}`
      keyByUrl.set(abs, k)
      imageUrls[k] = abs
    }
    return k
  }
  function backgroundIds(bgImage: string): string[] | undefined {
    if (!bgImage || bgImage === 'none') return undefined
    const ids: string[] = []
    const re = /url\(\s*(['"]?)(.*?)\1\s*\)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(bgImage))) {
      if (m[2]) ids.push(imageKey(m[2]))
    }
    return ids.length ? ids : undefined
  }

  // ---- 字型使用 ----
  const usedFonts = new Map<string, { family: string; weight: string; style: string }>()
  function noteFont(cs: CSSStyleDeclaration) {
    const family = (cs.fontFamily.split(',')[0] ?? '').trim().replace(/^["']|["']$/g, '')
    if (!family) return
    const key = `${family}|${cs.fontWeight}|${cs.fontStyle}`
    if (!usedFonts.has(key)) usedFonts.set(key, { family, weight: cs.fontWeight, style: cs.fontStyle })
  }

  // ---- 偽元素：換成真的 span 量測 ----
  const pseudoStyle = document.createElement('style')
  pseudoStyle.setAttribute('data-figma-pseudo-style', '')
  pseudoStyle.textContent = '[data-figma-pseudo-host~="before"]::before{content:none!important}'
    + '[data-figma-pseudo-host~="after"]::after{content:none!important}'
  const inserted: Element[] = []
  const hosts: Element[] = []
  function contentText(content: string): string | null {
    if (!content || content === 'none' || content === 'normal') return null
    const strings = content.match(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)
    if (!strings) return ''
    return strings.map(s => s.slice(1, -1).replace(/\\(.)/g, '$1')).join('')
  }
  const pseudoPlan: { el: Element; which: 'before' | 'after'; text: string; cs: CSSStyleDeclaration }[] = []
  for (const el of Array.from(document.body.querySelectorAll('*'))) {
    if (el instanceof SVGElement && !(el instanceof SVGSVGElement)) continue
    for (const which of ['before', 'after'] as const) {
      const cs = getComputedStyle(el, `::${which}`)
      const text = contentText(cs.content)
      if (text === null || cs.display === 'none') continue
      if (!text.trim() && !hasBox(cs)) continue
      pseudoPlan.push({ el, which, text, cs })
    }
  }
  // 先複製所有 computed style（插入 span 前讀完，避免互相影響），再插入
  const pseudoSpans = pseudoPlan.map((p) => {
    const span = document.createElement('span')
    span.setAttribute('data-figma-pseudo', p.which)
    for (let i = 0; i < p.cs.length; i++) {
      const prop = p.cs[i]!
      span.style.setProperty(prop, p.cs.getPropertyValue(prop))
    }
    // 複製來的 animation-* 會在 span 上重新從 0 開始播放（量到起始狀態），一律關掉
    span.style.setProperty('animation', 'none', 'important')
    span.style.setProperty('transition', 'none', 'important')
    span.textContent = p.text
    return { ...p, span }
  })
  for (const p of pseudoSpans) {
    if (p.which === 'before') p.el.insertBefore(p.span, p.el.firstChild)
    else p.el.appendChild(p.span)
    const prev = p.el.getAttribute('data-figma-pseudo-host')
    p.el.setAttribute('data-figma-pseudo-host', prev ? `${prev} ${p.which}` : p.which)
    inserted.push(p.span)
    hosts.push(p.el)
  }
  document.head.appendChild(pseudoStyle)

  // ---- 文字區塊判斷 ----
  // 文字區塊的子元素可以是 inline 或 inline-block（GSAP SplitText 的字／字元，transform 是動畫殘留，忽略），
  // 前提是自己沒有框、內距、裁切、定位、隱藏，且只包文字。拆字標題常見的「逐行 block/flex + 逐字 block」
  // 只在每個葉節點都是單一字元、而且字與字之間沒有額外間距時才接受（allowBlock），
  // 避免把一排 block 連結、分頁、評分星號或會裁切的數字滾輪併成一段字。
  const INLINE_DISPLAYS = new Set(['inline', 'inline-block'])
  const BLOCK_DISPLAYS = new Set(['block', 'flex', 'inline-flex'])
  const noGap = (v: string) => v === 'normal' || parseFloat(v) === 0
  const clipsCs = (cs: CSSStyleDeclaration) => cs.overflowX !== 'visible' || cs.overflowY !== 'visible'
  function isTextPiece(el: Element, allowBlock: boolean): boolean {
    const tag = el.tagName.toLowerCase()
    if (tag === 'br') return true
    if (REPLACED.has(tag) || el instanceof SVGElement) return false
    const cs = getComputedStyle(el)
    if (hasBox(cs) || hasPadding(cs)) return false
    if (cs.position === 'absolute' || cs.position === 'fixed' || cs.visibility !== 'visible') return false
    if (cs.display !== 'inline') {
      if (!INLINE_DISPLAYS.has(cs.display) && !(allowBlock && BLOCK_DISPLAYS.has(cs.display))) return false
      if (clipsCs(cs)) return false
      // 正的 margin 是刻意拉開的間距；負的（例如全形逗號往前收 1–3px）只是字距微調
      const sides = allowBlock ? ['top', 'right', 'bottom', 'left'] : ['right', 'left']
      if (sides.some(d => parseFloat(cs.getPropertyValue(`margin-${d}`)) > 0)) return false
    }
    return piecesOnly(el, allowBlock)
  }
  function piecesOnly(el: Element, allowBlock: boolean): boolean {
    if (allowBlock) {
      // 逐字模式：容器不能用 gap 拉開字距，flex 只接受由左到右一列
      const cs = getComputedStyle(el)
      if (cs.display === 'grid' || cs.display === 'inline-grid') return false
      if (!noGap(cs.columnGap) || !noGap(cs.rowGap)) return false
      if ((cs.display === 'flex' || cs.display === 'inline-flex') && cs.flexDirection !== 'row') return false
    }
    return Array.from(el.childNodes).every(c =>
      c.nodeType === Node.TEXT_NODE || c.nodeType === Node.COMMENT_NODE
      || (c.nodeType === Node.ELEMENT_NODE && isTextPiece(c as Element, allowBlock)))
  }
  /** 逐字拆開：所有非空白文字都在子孫元素裡、每個葉元素只有一個字元，且至少兩個。 */
  function isCharSplit(el: Element): boolean {
    let leaves = 0
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!(t.textContent ?? '').trim()) continue
      const parent = t.parentElement
      if (!parent || parent === el || Array.from(parent.textContent ?? '').length !== 1) return false
      leaves++
    }
    return leaves >= 2
  }
  /** 合併後的行數 × 行高不能超過元素本身的高度：超過代表有字被藏起來（數字滾輪之類），不能攤平成文字。 */
  function fitsOwnHeight(el: Element): boolean {
    const cs = getComputedStyle(el)
    const lines = buildText(el).characters.split('\n').length
    const fontSize = parseFloat(cs.fontSize) || 16
    const lh = cs.lineHeight === 'normal' ? fontSize * 1.2 : parseFloat(cs.lineHeight) || fontSize * 1.2
    return lines * lh <= el.getBoundingClientRect().height + 2
  }
  function isTextBlock(el: Element): boolean {
    if (!(el.textContent ?? '').trim()) return false
    if (piecesOnly(el, false)) return true
    if (!isCharSplit(el)) return false
    // 自己或父層（最近一個會變成 frame 的祖先）真的裁到內容時不合併，否則會丟掉裁切。
    // 只看 overflow 不夠：section 常整段 overflow:hidden，但標題完整在裡面，照樣要合併。
    if (clipsCs(getComputedStyle(el)) && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1)) return false
    const parent = el.parentElement
    if (parent && clipsCs(getComputedStyle(parent))) {
      const r = el.getBoundingClientRect()
      const pr = parent.getBoundingClientRect()
      if (r.left < pr.left - 1 || r.top < pr.top - 1 || r.right > pr.right + 1 || r.bottom > pr.bottom + 1) return false
    }
    return piecesOnly(el, true) && fitsOwnHeight(el)
  }
  /** 拆字標題裡的一行：block 層級、且不是 flex 容器的項目（flex item 會被 blockify，不代表換行）。 */
  function startsLine(e: Element): boolean {
    const d = getComputedStyle(e).display
    if (!BLOCK_DISPLAYS.has(d) || d === 'inline-flex') return false
    const pd = e.parentElement ? getComputedStyle(e.parentElement).display : ''
    return pd !== 'flex' && pd !== 'inline-flex'
  }
  /** 依 white-space 規則合併文字，同時追蹤每個字來自哪段 run。 */
  function buildText(el: Element): NonNullable<RawNode['text']> {
    const keep = preserves(getComputedStyle(el).whiteSpace)
    const chars: string[] = []
    const owner: number[] = []
    const styles: Record<string, string>[] = []
    let current = -1
    let currentKey = ''
    let currentEl: Element | null = null
    function styleIndexFor(e: Element): number {
      if (e === currentEl) return current
      const ecs = getComputedStyle(e)
      const style = pick(ecs, TEXT_KEYS)
      // 漸層字（background-clip: text）：漸層的範圍是這個元素的框，記下來給外掛對齊
      if (ecs.backgroundClip === 'text' || ecs.getPropertyValue('-webkit-background-clip') === 'text') {
        const r = e.getBoundingClientRect()
        style['clip-box'] = [r.left + sx, r.top + sy, r.width, r.height].map(v => Math.round(v * 100) / 100).join(' ')
      }
      const key = TEXT_KEYS.map(k => style[k]).join('|') + '|' + (style['clip-box'] ?? '')
      currentEl = e
      if (key !== currentKey) {   // 相鄰同樣式（例如逐字拆開的 span）共用一段 run
        styles.push(style)
        current = styles.length - 1
        currentKey = key
      }
      return current
    }
    function push(ch: string, idx: number) {
      chars.push(ch)
      owner.push(idx)
    }
    function visit(node: Node, styleEl: Element) {
      if (node.nodeType === Node.TEXT_NODE) {
        const idx = styleIndexFor(styleEl)
        for (const ch of node.textContent ?? '') {
          if (!keep && /\s/.test(ch)) {
            const last = chars[chars.length - 1]
            if (chars.length === 0 || last === ' ' || last === '\n') continue
            push(' ', idx)
          } else push(ch, idx)
        }
        return
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return
      const e = node as Element
      if (e.tagName.toLowerCase() === 'br') {
        if (!keep && chars[chars.length - 1] === ' ') { chars.pop(); owner.pop() }
        push('\n', styleIndexFor(styleEl))
        return
      }
      if (chars.length && chars[chars.length - 1] !== '\n' && startsLine(e)) {
        if (!keep && chars[chars.length - 1] === ' ') { chars.pop(); owner.pop() }
        push('\n', styleIndexFor(styleEl))
      }
      for (const c of Array.from(e.childNodes)) visit(c, e)
      currentEl = null
    }
    for (const c of Array.from(el.childNodes)) visit(c, el)
    if (!keep) while (chars.length && chars[chars.length - 1] === ' ') { chars.pop(); owner.pop() }

    const runs: { start: number; end: number; style: Record<string, string> }[] = []
    let offset = 0
    owner.forEach((o, i) => {
      const len = chars[i]!.length   // 代理對字元在 JS 字串中佔 2
      const last = runs[runs.length - 1]
      if (last && last.style === styles[o]) last.end += len
      else runs.push({ start: offset, end: offset + len, style: styles[o]! })
      offset += len
    })
    return { characters: chars.join(''), runs }
  }

  // ---- 節點建立 ----
  function textNodeRaw(t: Text, parent: Element, index: number): RawNode | null {
    const cs = getComputedStyle(parent)
    const characters = collapseText(t.textContent ?? '', cs.whiteSpace)
    if (!characters) return null
    const range = document.createRange()
    range.selectNodeContents(t)
    noteFont(cs)
    const style = pick(cs, TEXT_NODE_KEYS)
    return {
      id: nextId++,
      tag: '#text',
      classList: [],
      path: `${pathOf(parent)}>#text(${index})`,
      rect: pageRect(range.getBoundingClientRect()),
      style,
      text: { characters, runs: [{ start: 0, end: characters.length, style: pick(cs, TEXT_KEYS) }] },
      children: [],
    }
  }

  function elementRaw(el: Element): RawNode | null {
    const tag = el.tagName.toLowerCase()
    if (SKIP_TAGS.has(tag)) return null
    const cs = getComputedStyle(el)
    if (cs.display === 'none') return null

    const pseudo = el.getAttribute('data-figma-pseudo')
    const path = pseudo ? `${pathOf(el.parentElement!)}::${pseudo}` : pathOf(el)
    const node: RawNode = {
      id: nextId++,
      tag: pseudo ? `::${pseudo}` : tag,
      classList: pseudo ? [] : Array.from(el.classList),
      path,
      rect: pageRect(el.getBoundingClientRect()),
      style: pick(cs, STYLE_KEYS),
      children: [],
    }
    if (el.id && !pseudo) node.elId = el.id
    const dataName = pseudo ? '' : el.getAttribute('data-name')?.trim()
    if (dataName) node.dataName = dataName
    const dataComponent = pseudo ? '' : el.getAttribute('data-component')?.trim()
    if (dataComponent) node.dataComponent = dataComponent
    const bgIds = backgroundIds(cs.backgroundImage)
    if (bgIds) node.backgroundImageIds = bgIds

    if (el instanceof SVGSVGElement) {
      node.svg = serializeSvg(el, cs)
      return node
    }
    if (tag === 'img') {
      const img = el as HTMLImageElement
      const src = img.currentSrc || img.src
      if (src) node.image = { imageId: imageKey(src), objectFit: cs.objectFit }
      return node
    }
    if (tag === 'video') {
      const poster = (el as HTMLVideoElement).poster
      node.image = { imageId: poster ? imageKey(poster) : `screenshot:${path}`, objectFit: cs.objectFit }
      return node
    }
    // canvas（含 WebGL 的 3D 主視覺）內容讀不到 DOM，跟 iframe 一樣以元素截圖當圖片
    if (tag === 'iframe' || tag === 'canvas') {
      node.image = { imageId: `screenshot:${path}`, objectFit: 'fill' }
      return node
    }

    if (isTextBlock(el)) {
      const text = buildText(el)
      if (text.characters) {
        if (hasBox(cs) || hasPadding(cs)) {
          // 自身有框/內距：外層保留成 frame，文字放進子節點，量測內容範圍
          const range = document.createRange()
          range.selectNodeContents(el)
          node.children.push({
            id: nextId++,
            tag: '#text',
            classList: [],
            path: `${path}>#text`,
            rect: pageRect(range.getBoundingClientRect()),
            style: pick(cs, TEXT_NODE_KEYS),
            text,
            children: [],
          })
        } else {
          node.text = text
        }
        noteRunFonts(el)
        return node
      }
    }

    let textIndex = 0
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === Node.TEXT_NODE) {
        textIndex++
        const t = textNodeRaw(c as Text, el, textIndex)
        if (t) node.children.push(t)
      } else if (c.nodeType === Node.ELEMENT_NODE) {
        const child = elementRaw(c as Element)
        if (child) node.children.push(child)
      }
    }
    return node
  }
  function noteRunFonts(el: Element) {
    noteFont(getComputedStyle(el))
    for (const e of Array.from(el.querySelectorAll('*'))) noteFont(getComputedStyle(e))
  }

  let root: RawNode
  let fonts: FontUse[]
  let gsapTweens: InPageExtract['gsapTweens']
  try {
    root = elementRaw(document.body) ?? {
      id: nextId++, tag: 'body', classList: [], path: 'body', rect: { x: 0, y: 0, width: 0, height: 0 }, style: {}, children: [],
    }

    // ---- 字型來源 ----
    const linkHrefs = Array.from(document.querySelectorAll('link[href], script[src]'))
      .map(e => e.getAttribute('href') ?? e.getAttribute('src') ?? '')
    const googleFamilies = new Set<string>()
    for (const href of linkHrefs) {
      if (!href.includes('fonts.googleapis.com')) continue
      try {
        const u = new URL(href, document.baseURI)
        for (const f of u.searchParams.getAll('family')) {
          for (const part of f.split('|')) googleFamilies.add(part.split(':')[0]!.replace(/\+/g, ' ').trim().toLowerCase())
        }
      } catch { /* 略過壞掉的網址 */ }
    }
    const hasTypekit = linkHrefs.some(h => h.includes('typekit.net'))
    const ownFaces = new Set<string>()
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRuleList
      try { rules = sheet.cssRules } catch { continue }
      const google = (sheet.href ?? '').includes('fonts.googleapis.com')
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSFontFaceRule) {
          const fam = rule.style.getPropertyValue('font-family').trim().replace(/^["']|["']$/g, '').toLowerCase()
          if (google) googleFamilies.add(fam)
          else ownFaces.add(fam)
        }
      }
    }
    const loadedFamilies = new Map<string, FontUse['source']>()
    function classify(family: string): FontUse['source'] {
      const f = family.toLowerCase()
      if (googleFamilies.has(f)) return 'google'
      if (hasTypekit && !ownFaces.has(f)) return 'typekit'
      return 'custom'
    }
    const fontMap = new Map<string, FontUse>()
    document.fonts.forEach((face) => {
      if (face.status !== 'loaded') return
      const family = face.family.replace(/^["']|["']$/g, '')
      const source = classify(family)
      loadedFamilies.set(family.toLowerCase(), source)
      const key = `${family}|${face.weight}|${face.style}`
      if (!fontMap.has(key)) fontMap.set(key, { family, weight: face.weight, style: face.style, source })
    })
    for (const u of usedFonts.values()) {
      const key = `${u.family}|${u.weight}|${u.style}`
      if (fontMap.has(key)) continue
      fontMap.set(key, { ...u, source: loadedFamilies.get(u.family.toLowerCase()) ?? 'system' })
    }
    fonts = Array.from(fontMap.values())

    // ---- GSAP ----
    try {
      const gsap = (window as unknown as { gsap?: { globalTimeline?: { getChildren?: (a: boolean, b: boolean, c: boolean) => unknown[] } } }).gsap
      const children = gsap?.globalTimeline?.getChildren?.(true, true, false)
      if (children) {
        gsapTweens = children.map((tw) => {
          const t = tw as { targets: () => unknown[]; vars: Record<string, unknown> }
          const targets = t.targets().filter((x): x is Element => x instanceof Element).map(pathOf)
          const vars = JSON.parse(JSON.stringify(t.vars, (_k, v) => (v instanceof Element ? pathOf(v) : v))) as Record<string, unknown>
          return { targets, vars }
        })
      }
    } catch {
      gsapTweens = undefined
    }
  } finally {
    // 還原 DOM：移除量測用的 span 與樣式
    for (const s of inserted) s.remove()
    for (const h of hosts) h.removeAttribute('data-figma-pseudo-host')
    pseudoStyle.remove()
  }

  const htmlBg = getComputedStyle(document.documentElement).backgroundColor
  const bodyBg = getComputedStyle(document.body).backgroundColor
  const pageBackground = !transparent(htmlBg) ? htmlBg : !transparent(bodyBg) ? bodyBg : 'rgb(255, 255, 255)'

  const result: InPageExtract = {
    root,
    fonts,
    pageHeight: Math.max(document.documentElement.scrollHeight, document.body.scrollHeight),
    pageBackground,
    imageUrls,
  }
  if (gsapTweens) result.gsapTweens = gsapTweens
  return result
}

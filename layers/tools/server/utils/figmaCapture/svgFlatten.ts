// SVG 圖檔改畫成向量前的整理：Figma 的 SVG 匯入不支援 filter，<use> 與 <mask> 也常出錯。
// cairo（PDF / Illustrator 轉出）的 SVG 把整個圖案包在「mask + 去色 filter」裡，filter 一掉 mask 就變全黑、圖案全被遮掉。
// 這裡把 <use> 展開成實體內容，把「內容全是不透明形狀、經去色 filter 變白」的 mask 改成等效的 clipPath。

type Node = El | string
interface El { tag: string; attrs: Record<string, string>; children: Node[] }

const TOKEN_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|[^<]+/gi
const ATTR_RE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'line'])
/** 去色 filter：RGB 一律變 1、alpha 不變（cairo 的 filter-remove-color） */
const TO_WHITE_MATRIX = '0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0'
const MAX_DEPTH = 32

/** 簡易 XML 解析；不成對的標籤就放棄（回 null）。 */
function parse(src: string): { prolog: string; root: El } | null {
  const top: El = { tag: '#root', attrs: {}, children: [] }
  const stack: El[] = [top]
  let prolog = ''
  for (const m of src.matchAll(TOKEN_RE)) {
    const cur = stack[stack.length - 1]!
    const [tok, closeTag, openTag, attrSrc, selfClose] = m
    if (closeTag) {
      if (cur.tag !== closeTag || stack.length === 1) return null
      stack.pop()
    } else if (openTag) {
      const attrs: Record<string, string> = {}
      for (const a of (attrSrc ?? '').matchAll(ATTR_RE)) attrs[a[1]!] = a[2] ?? a[3] ?? ''
      const el: El = { tag: openTag, attrs, children: [] }
      cur.children.push(el)
      if (!selfClose) stack.push(el)
    } else if (stack.length === 1 && !top.children.some(c => typeof c !== 'string')) prolog += tok
    else cur.children.push(tok)
  }
  if (stack.length !== 1) return null
  const root = top.children.find((c): c is El => typeof c !== 'string' && c.tag === 'svg')
  return root ? { prolog, root } : null
}

function serialize(n: Node): string {
  if (typeof n === 'string') return n
  const attrs = Object.entries(n.attrs).map(([k, v]) => v.includes('"') ? ` ${k}='${v}'` : ` ${k}="${v}"`).join('')
  return n.children.length ? `<${n.tag}${attrs}>${n.children.map(serialize).join('')}</${n.tag}>` : `<${n.tag}${attrs}/>`
}

function walk(el: El, fn: (el: El) => void): void {
  fn(el)
  for (const c of el.children) if (typeof c !== 'string') walk(c, fn)
}

const hrefOf = (el: El) => (el.attrs['href'] ?? el.attrs['xlink:href'] ?? '').trim()
const urlId = (v: string | undefined) => v?.match(/^\s*url\(\s*['"]?#([^'")\s]+)['"]?\s*\)\s*$/)?.[1]

function clone(el: El): El {
  return { tag: el.tag, attrs: { ...el.attrs }, children: el.children.map(c => typeof c === 'string' ? c : clone(c)) }
}

/** <use> 換成 <g transform=translate(x,y)> + 被引用內容的複本（遞迴展開；循環或太深就留著不動）。 */
function expandUses(el: El, ids: Map<string, El>, seen: string[] = []): void {
  el.children = el.children.map((c) => {
    if (typeof c === 'string') return c
    if (c.tag !== 'use') { expandUses(c, ids, seen); return c }
    const id = hrefOf(c).replace(/^#/, '')
    const target = ids.get(id)
    if (!target || seen.includes(id) || seen.length >= MAX_DEPTH) return c
    const copy = clone(target)
    delete copy.attrs['id']
    if (copy.tag === 'symbol') { copy.tag = 'g'; delete copy.attrs['viewBox']; delete copy.attrs['preserveAspectRatio'] }
    const { x, y, width: _w, height: _h, href: _a, 'xlink:href': _b, transform, ...rest } = c.attrs
    const dx = parseFloat(x ?? '') || 0, dy = parseFloat(y ?? '') || 0
    const shift = dx || dy ? `translate(${dx} ${dy})` : ''
    const t = [transform, shift].filter(Boolean).join(' ')
    const g: El = { tag: 'g', attrs: { ...rest, ...(t ? { transform: t } : {}) }, children: [copy] }
    expandUses(g, ids, [...seen, id])
    return g
  })
}

function isToWhiteFilter(f: El | undefined): boolean {
  if (!f || f.tag !== 'filter') return false
  const prims = f.children.filter((c): c is El => typeof c !== 'string')
  if (prims.length !== 1 || prims[0]!.tag !== 'feColorMatrix') return false
  const p = prims[0]!
  if ((p.attrs['type'] ?? 'matrix') !== 'matrix') return false
  return (p.attrs['values'] ?? '').trim().split(/[\s,]+/).map(Number).join(' ') === TO_WHITE_MATRIX
}

/**
 * mask 的內容若是「去色 filter 裡的不透明形狀」，alpha 就是形狀覆蓋範圍 → 收集這些形狀（連同一路累積的 transform）。
 * 有任何看不懂的（圖片、文字、半透明、漸層、其他 filter）就回 null，保留原 mask。
 */
function maskShapes(mask: El, ids: Map<string, El>): El[] | null {
  const out: El[] = []
  const visit = (el: El, transform: string, whitened: boolean): boolean => {
    const op = el.attrs['opacity'] ?? el.attrs['fill-opacity']
    if (op !== undefined && parseFloat(op) < 1) return false
    if (el.attrs['mask']) return false
    const f = urlId(el.attrs['filter'])
    if (f) { if (!isToWhiteFilter(ids.get(f))) return false; whitened = true }
    const t = [transform, el.attrs['transform']].filter(Boolean).join(' ')
    if (SHAPES.has(el.tag)) {
      if (!whitened || /^\s*url\(/.test(el.attrs['fill'] ?? '') || el.attrs['fill'] === 'none') return false
      const { fill: _f, 'fill-opacity': _o, stroke: _s, 'clip-path': _c, id: _i, 'fill-rule': rule, transform: _t, ...geo } = el.attrs
      out.push({ tag: el.tag, attrs: { ...geo, ...(rule ? { 'clip-rule': rule } : {}), ...(t ? { transform: t } : {}) }, children: [] })
      return true
    }
    if (el.tag !== 'g' && el.tag !== 'mask') return false
    // 形狀所在 <g> 上的 clip-path：cairo 都是整張圖大小的框，忽略不影響結果
    return el.children.every(c => typeof c === 'string' ? !c.trim() : visit(c, t, whitened))
  }
  return visit(mask, '', false) && out.length ? out : null
}

/** 整理成 Figma 匯入畫得出來的 SVG；沒有 <use> / mask / filter 或解析失敗就原樣回傳。 */
export function flattenSvgForFigma(src: string): string {
  if (!/<use[\s>]|\smask\s*=|\sfilter\s*=/i.test(src)) return src
  const parsed = parse(src)
  if (!parsed) return src
  const { prolog, root } = parsed
  const ids = new Map<string, El>()
  walk(root, (el) => { if (el.attrs['id']) ids.set(el.attrs['id'], el) })

  // 先展開 defs 以外的 <use>（defs 內的原件照舊，只當被複製的來源）
  for (const c of root.children) if (typeof c !== 'string' && c.tag !== 'defs') expandUses(c, ids)
  root.children = root.children.map((c) => {
    if (typeof c === 'string' || c.tag !== 'use') return c
    const holder: El = { tag: 'g', attrs: {}, children: [c] }
    expandUses(holder, ids)
    return holder.children[0]!
  })

  const clips: El[] = []
  const converted = new Map<string, string | null>()
  const clipFor = (maskId: string): string | null => {
    if (converted.has(maskId)) return converted.get(maskId)!
    const mask = ids.get(maskId)
    let clipId: string | null = null
    if (mask && mask.tag === 'mask') {
      const m = clone(mask)
      expandUses(m, ids)
      const shapes = maskShapes(m, ids)
      if (shapes) {
        clipId = `figma-mask-${clips.length}`
        clips.push({ tag: 'clipPath', attrs: { id: clipId }, children: shapes })
      }
    }
    converted.set(maskId, clipId)
    return clipId
  }
  const replaceMasks = (el: El): void => {
    el.children = el.children.map((c) => {
      if (typeof c === 'string' || c.tag === 'defs') return c
      replaceMasks(c)
      const maskId = urlId(c.attrs['mask'])
      const clipId = maskId ? clipFor(maskId) : null
      if (!clipId) return c
      delete c.attrs['mask']
      if (!c.attrs['clip-path']) { c.attrs['clip-path'] = `url(#${clipId})`; return c }
      return { tag: 'g', attrs: { 'clip-path': `url(#${clipId})` }, children: [c] }
    })
  }
  replaceMasks(root)
  if (clips.length) root.children.unshift({ tag: 'defs', attrs: {}, children: clips })
  return prolog + serialize(root)
}

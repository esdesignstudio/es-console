import type {
  CaptureDoc, DrawDoc, DrawEffect, DrawFrame, DrawImage, DrawLayout, DrawNode, DrawPaint, DrawSvg, DrawText,
  DrawTextRun, RawNode, RGBA, ViewportCapture,
} from '~~/layers/tools/shared/figma-capture/types'
import { parseFontFamilyList } from '~~/layers/tools/shared/figma-capture/fonts'
import { parseBackgroundLayers, parseBoxShadow, parseColor, parseGradient, parsePx } from './css'
import { inferLayout, inferSizing, isOutOfFlow } from './layout'
import { layerName } from './naming'
import { pruneTree } from './prune'
import { flattenSvgForFigma } from './svgFlatten'

const FONT_SUFFIX_RE = /[\s_-]*(ttf|otf|woff2?)$/i

/** 'LINE Seed TW_TTF' → ['LINE Seed TW', 'LINE Seed TW_TTF']：去掉檔案格式後綴的名稱排前面，原名保留；去重保留第一次出現。 */
export function expandFontFamilies(families: string[]): string[] {
  const out: string[] = []
  for (const f of families) {
    const base = f.replace(FONT_SUFFIX_RE, '').trim()
    for (const name of base && base !== f ? [base, f] : [f]) if (!out.includes(name)) out.push(name)
  }
  return out
}

/** 圖片資訊；svgs = SVG 圖檔的原始碼（imageId → 內容，由呼叫端從磁碟讀進來） */
interface Images { assets: CaptureDoc['images']; svgs: Record<string, string> }
type Quad = [number, number, number, number]

const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 }
const SPACER_COUNTER = 0.01

// ---- 樣式轉換 ----

function backgroundFills(n: RawNode, images: Images): DrawPaint[] {
  const s = n.style
  const fills: DrawPaint[] = []
  const bg = parseColor(s['background-color'] ?? '')
  if (bg && bg.a > 0) fills.push({ type: 'SOLID', color: bg })

  const layers = parseBackgroundLayers(s['background-image'] ?? '')
  const sizes = parseBackgroundLayers(s['background-size'] ?? '')
  const repeats = parseBackgroundLayers(s['background-repeat'] ?? '')
  const ids = n.backgroundImageIds ?? []
  const top: DrawPaint[] = []   // CSS 順序：第一層在最上
  let urlIdx = 0
  layers.forEach((layer, i) => {
    const l = layer.trim()
    if (/^url\(/i.test(l)) {
      const imageId = ids[urlIdx++]
      if (!imageId || images.assets[imageId]?.ok === false) return
      const size = (sizes.length ? sizes[i % sizes.length]! : 'auto').trim()
      const repeat = (repeats.length ? repeats[i % repeats.length]! : 'repeat').trim()
      const scaleMode = size === 'contain' ? 'FIT' : size === 'cover' ? 'FILL' : repeat.startsWith('repeat') || repeat === 'space' || repeat === 'round' ? 'TILE' : 'FILL'
      top.push({ type: 'IMAGE', imageId, scaleMode })
    } else {
      const g = parseGradient(l)
      if (g) top.push(g)
    }
  })
  // Figma 陣列最後一個在最上層 → 反序疊上
  return fills.concat(top.reverse())
}

function strokesOf(s: Record<string, string>): { strokes: DrawPaint[]; weights: Quad } {
  const sides = ['top', 'right', 'bottom', 'left']
  const weights = sides.map(d => parsePx(s[`border-${d}-width`] ?? '0px')) as Quad
  const max = Math.max(...weights)
  if (max <= 0) return { strokes: [], weights }
  // 四邊顏色不同 → 取最寬那邊的顏色
  const color = parseColor(s[`border-${sides[weights.indexOf(max)]}-color`] ?? '')
  if (!color || color.a <= 0) return { strokes: [], weights: [0, 0, 0, 0] }
  return { strokes: [{ type: 'SOLID', color }], weights }
}

/**
 * 外框與陰影一起算：CSS 常用 `box-shadow: inset 0 0 0 Npx` 畫一圈線，Figma 的內陰影只靠 spread、沒有模糊時畫不出來，
 * 所以沒有 border 的節點，把第一個「沒有位移、沒有模糊」的 inset 陰影改成同寬的內側外框（strokeAlign INSIDE）。
 */
function strokesAndEffects(s: Record<string, string>): { strokes: DrawPaint[]; weights: Quad; effects: DrawEffect[] } {
  const { strokes, weights } = strokesOf(s)
  const effects = parseBoxShadow(s['box-shadow'] ?? '')
  if (strokes.length) return { strokes, weights, effects }
  const i = effects.findIndex(e => e.type === 'INNER_SHADOW' && e.x === 0 && e.y === 0 && e.blur === 0 && e.spread > 0 && e.color.a > 0)
  if (i < 0) return { strokes, weights, effects }
  const ring = effects[i]!
  return {
    strokes: [{ type: 'SOLID', color: ring.color }],
    weights: [ring.spread, ring.spread, ring.spread, ring.spread],
    effects: effects.filter((_, k) => k !== i),
  }
}

function radiusOf(v: string | undefined, w: number, h: number): number {
  if (!v) return 0
  const first = v.trim().split(/\s+/)[0] ?? ''
  const n = parseFloat(first)
  if (!Number.isFinite(n)) return 0
  return first.endsWith('%') ? (n / 100) * Math.min(w, h) : n
}

function radiiOf(n: RawNode): Quad {
  const { width, height } = n.rect
  return ['top-left', 'top-right', 'bottom-right', 'bottom-left']
    .map(c => radiusOf(n.style[`border-${c}-radius`], width, height)) as Quad
}

const opacityOf = (n: RawNode) => {
  const o = parseFloat(n.style.opacity ?? '1')
  return Number.isFinite(o) ? o : 1
}

function textRuns(n: RawNode): DrawTextRun[] {
  const t = n.text!
  const runs = t.runs.length ? t.runs : [{ start: 0, end: t.characters.length, style: {} }]
  return runs.map(r => {
    const s = { ...n.style, ...r.style }
    const lh = s['line-height']
    const deco = s['text-decoration-line'] ?? s['text-decoration'] ?? ''
    const tt = s['text-transform']
    const paint = textPaintOf(s)
    return {
      start: r.start,
      end: r.end,
      families: expandFontFamilies(parseFontFamilyList(s['font-family'] ?? '')),
      weight: parseInt(s['font-weight'] ?? '400', 10) || 400,
      italic: s['font-style'] === 'italic' || s['font-style'] === 'oblique',
      fontSize: parsePx(s['font-size'] ?? '16px'),
      lineHeightPx: !lh || lh === 'normal' ? null : parsePx(lh),
      letterSpacingPx: s['letter-spacing'] === 'normal' ? 0 : parsePx(s['letter-spacing'] ?? '0'),
      color: paint ? paint.stops[0]!.color : parseColor(s.color ?? '') ?? BLACK,
      ...(paint ? { paint } : {}),
      ...(paint && clipBoxOf(s['clip-box'], n) ? { paintBox: clipBoxOf(s['clip-box'], n)! } : {}),
      decoration: deco.includes('underline') ? 'UNDERLINE' : deco.includes('line-through') ? 'STRIKETHROUGH' : 'NONE',
      textCase: tt === 'uppercase' ? 'UPPER' : tt === 'lowercase' ? 'LOWER' : tt === 'capitalize' ? 'TITLE' : 'ORIGINAL',
    } satisfies DrawTextRun
  })
}

/** `background-clip: text` 的漸層字：取第一層漸層當文字填色（舊版外掛只認 color，所以 color 放第一個顏色）。 */
function textPaintOf(s: Record<string, string>): Extract<DrawPaint, { stops: unknown }> | undefined {
  if (s['background-clip'] !== 'text' && s['-webkit-background-clip'] !== 'text') return
  for (const layer of parseBackgroundLayers(s['background-image'] ?? '')) {
    const g = parseGradient(layer)
    if (g && g.type !== 'SOLID' && g.type !== 'IMAGE') return g
  }
}

/** 擷取時記下的漸層字元素框（頁面座標 'x y w h'）→ 相對文字節點。 */
function clipBoxOf(v: string | undefined, n: RawNode): [number, number, number, number] | null {
  const p = (v ?? '').split(' ').map(Number)
  if (p.length !== 4 || p.some(x => !Number.isFinite(x)) || p[2]! <= 0 || p[3]! <= 0) return null
  return [p[0]! - n.rect.x, p[1]! - n.rect.y, p[2]!, p[3]!]
}

/** SVG 圖檔改成 svg 節點：根元素的寬高設成版面上的大小，原尺寸補成 viewBox，拉伸方式跟 <img> 一樣（object-fit 預設 fill）。 */
export function sizeSvgImage(src: string, width: number, height: number, objectFit: string): string | null {
  const start = src.search(/<svg[\s>]/i)
  if (start < 0) return null
  const end = src.indexOf('>', start)
  if (end < 0) return null
  let tag = src.slice(start, end)
  const attr = (name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1]
  const drop = (name: string) => { tag = tag.replace(new RegExp(`\\s${name}\\s*=\\s*["'][^"']*["']`, 'gi'), '') }
  const w0 = parseFloat(attr('width') ?? ''), h0 = parseFloat(attr('height') ?? '')
  if (!attr('viewBox') && w0 > 0 && h0 > 0) tag += ` viewBox="0 0 ${w0} ${h0}"`
  drop('width'); drop('height')
  if (objectFit !== 'contain') {
    drop('preserveAspectRatio')
    tag += objectFit === 'cover' ? ' preserveAspectRatio="xMidYMid slice"' : ' preserveAspectRatio="none"'
  }
  tag = tag.replace(/^<svg/i, `<svg width="${width}" height="${height}"`)
  return tag + src.slice(end)
}

function alignOf(v: string | undefined): DrawText['align'] {
  switch (v) {
    case 'center': return 'CENTER'
    case 'right': case 'end': return 'RIGHT'
    case 'justify': return 'JUSTIFIED'
    default: return 'LEFT'
  }
}

// ---- 節點轉換 ----

function convert(n: RawNode, parent: RawNode, parentLayout: DrawLayout | null, absolute: boolean, images: Images): DrawNode {
  const base = {
    name: layerName(n),
    x: n.rect.x - parent.rect.x,
    y: n.rect.y - parent.rect.y,
    width: n.rect.width,
    height: n.rect.height,
    opacity: opacityOf(n),
    absolute,
    rawId: n.id,
    tag: n.tag,
    ...(n.motion ? { motion: n.motion } : {}),
  }
  // 絕對定位子節點在 Figma 中不參與 sizing
  const leafSizing = absolute ? { h: 'FIXED' as const, v: 'FIXED' as const } : inferSizing(n, parent, parentLayout, null)

  if (n.text) {
    return { ...base, kind: 'text', sizingH: leafSizing.h, sizingV: leafSizing.v, characters: n.text.characters, runs: textRuns(n), align: alignOf(n.style['text-align']) } satisfies DrawText
  }
  if (n.svg) {
    // 擷取時已把小於上限的 SVG 圖檔直接寫進 n.svg，所以這裡也要攤平（不只 draw API 的 svgImages）
    return { ...base, kind: 'svg', sizingH: leafSizing.h, sizingV: leafSizing.v, svg: flattenSvgForFigma(n.svg) } satisfies DrawSvg
  }
  if (n.image) {
    const svg = images.svgs[n.image.imageId]
    const sized = svg ? sizeSvgImage(svg, n.rect.width, n.rect.height, n.image.objectFit) : null
    if (sized) return { ...base, kind: 'svg', sizingH: leafSizing.h, sizingV: leafSizing.v, svg: sized } satisfies DrawSvg
    return {
      ...base, kind: 'image', sizingH: leafSizing.h, sizingV: leafSizing.v, imageId: n.image.imageId,
      scaleMode: n.image.objectFit === 'contain' ? 'FIT' : 'FILL', radii: radiiOf(n),
    } satisfies DrawImage
  }
  return convertFrame(n, parent, parentLayout, absolute, images, base)
}

function convertFrame(
  n: RawNode, parent: RawNode, parentLayout: DrawLayout | null, absolute: boolean, images: Images,
  base: Omit<DrawFrame, 'kind' | 'layout' | 'fills' | 'strokes' | 'strokeWeights' | 'radii' | 'effects' | 'clip' | 'children' | 'sizingH' | 'sizingV'>,
): DrawFrame {
  const flow = n.children.filter(c => !isOutOfFlow(c))
  const inferred = flow.length ? inferLayout(n, flow) : null
  const layout = inferred?.layout ?? null
  const sizing = absolute ? { h: 'FIXED' as const, v: 'FIXED' as const } : inferSizing(n, parent, parentLayout, layout)

  const children: DrawNode[] = []
  if (inferred) {
    // Figma 後面的圖層畫在上面：負 z 的定位元素放最前（最底），一般內容照 Auto Layout 順序，其餘定位元素依 z 由小到大。
    // Auto Layout 的子層不能跟絕對定位的圖層交錯，所以只要排版流裡有定位的兄弟畫在它上面，就整個放到最底：
    // z 比較高（例如 z-index 2 的主視覺 section 之於 z-index 1 的背景光暈），或 z 相同但 DOM 排在後面
    // （例如頁尾先放 absolute 裝飾圖、再放 relative 內容，兩個都是 z auto）
    const outOfFlow = paintOrder(n.children.filter(c => isOutOfFlow(c)))
    const domIndex = new Map(n.children.map((c, i) => [c, i]))
    const positionedFlow = flow.filter(isPositioned)
    const below = (c: RawNode) => paintKey(c) < 0 || positionedFlow.some(s =>
      paintKey(s) > paintKey(c) || (paintKey(s) === paintKey(c) && domIndex.get(s)! > domIndex.get(c)!))
    for (const c of outOfFlow) if (below(c)) children.push(convert(c, n, inferred.layout, true, images))
    const ordered = inferred.order.map(i => flow[i]!)
    ordered.forEach((c, i) => {
      for (const sp of inferred.spacers) if (sp.beforeIndex === i) children.push(spacerFrame(sp.size, inferred.layout.mode))
      children.push(convert(c, n, inferred.layout, false, images))
    })
    for (const c of outOfFlow) if (!below(c)) children.push(convert(c, n, inferred.layout, true, images))
  } else {
    // 無 Auto Layout：絕對座標，absolute 旗標不用；順序照 CSS 繪製順序
    for (const c of paintOrder(n.children)) children.push(convert(c, n, null, false, images))
  }

  const { strokes, weights, effects } = strokesAndEffects(n.style)
  const o = n.style.overflow
  return {
    ...base,
    kind: 'frame',
    sizingH: sizing.h,
    sizingV: sizing.v,
    layout,
    fills: backgroundFills(n, images),
    strokes,
    strokeWeights: weights,
    radii: radiiOf(n),
    effects,
    clip: o === 'hidden' || o === 'clip' || o === 'auto' || o === 'scroll',
    children,
  }
}

const isPositioned = (n: RawNode) => (n.style.position ?? 'static') !== 'static'
const zIndexOf = (n: RawNode) => {
  const z = Number.parseInt(n.style['z-index'] ?? '', 10)
  return isPositioned(n) && Number.isFinite(z) ? z : 0
}

/**
 * CSS 繪製順序（簡化）：負 z → 未定位的一般內容 → 定位且 z auto/0 → 正 z 由小到大；同層同序維持 DOM 順序。
 * 回傳的陣列越後面越上層（對應 Figma 的圖層順序）。
 */
function paintOrder(nodes: RawNode[]): RawNode[] {
  return nodes.map((n, i) => ({ n, i, k: paintKey(n) })).sort((a, b) => a.k - b.k || a.i - b.i).map(x => x.n)
}

/** 繪製層級：負 z < 未定位 (0) < 定位且 z auto/0 (0.5) < 正 z */
function paintKey(n: RawNode): number {
  const z = zIndexOf(n)
  if (z !== 0) return z
  return isPositioned(n) ? 0.5 : 0
}

/**
 * position: fixed 且 z-index > 0 的元素浮在最上層：從所在位置拿出來，接到最外層（座標本來就是頁面座標）。
 * 祖先有 transform / filter / perspective 時 fixed 會改相對該祖先，那種就留在原處。
 */
function hoistFixed(root: RawNode): RawNode {
  const hoisted: RawNode[] = []
  const createsContainingBlock = (n: RawNode) =>
    (n.style.transform ?? 'none') !== 'none' || (n.style.filter ?? 'none') !== 'none' || (n.style.perspective ?? 'none') !== 'none'
  const visit = (n: RawNode, hoistable: boolean): RawNode => {
    const childHoistable = hoistable && !createsContainingBlock(n)
    const kept: RawNode[] = []
    for (const c of n.children) {
      // 只提 z > 0 的（header、彈窗這類浮在最上層的）；z 0 / auto / 負的 fixed 多半是背景，
      // 提出來會蓋到 z 較高的內容（Figma 圖層不能跨群組交錯），留在原處較接近原畫面
      if (childHoistable && c.style.position === 'fixed' && zIndexOf(c) > 0) hoisted.push(visit(c, false))
      else kept.push(visit(c, childHoistable))
    }
    return { ...n, children: kept }
  }
  const out = visit(root, true)
  return hoisted.length ? { ...out, children: [...out.children, ...hoisted] } : out
}

function spacerFrame(size: number, mode: DrawLayout['mode']): DrawFrame {
  const horizontal = mode === 'HORIZONTAL'
  return {
    kind: 'frame', name: 'spacer', rawId: -1, x: 0, y: 0,
    width: horizontal ? size : SPACER_COUNTER, height: horizontal ? SPACER_COUNTER : size,
    opacity: 1, absolute: false, sizingH: 'FIXED', sizingV: 'FIXED',
    layout: null, fills: [], strokes: [], strokeWeights: [0, 0, 0, 0], radii: [0, 0, 0, 0],
    effects: [], clip: false, children: [],
  }
}

export function toDrawFrame(vp: ViewportCapture, images: Images): DrawFrame {
  // 根節點的 rect 強制為整頁，子節點座標與 layout 推斷才會以頁面為基準
  // 先把 fixed 元素提到最外層再過濾：原本包著它的 0×0 wrapper 變空殼，會被 pruneTree 移除
  const root: RawNode = { ...pruneTree(hoistFixed(vp.root), vp.width), rect: { x: 0, y: 0, width: vp.width, height: vp.pageHeight } }
  const base = {
    name: '', x: 0, y: 0, width: vp.width, height: vp.pageHeight, opacity: 1, absolute: false, rawId: root.id,
  }
  const frame = convertFrame(root, root, null, true, images, base)
  const bg = parseColor(vp.pageBackground)
  return {
    ...frame,
    name: `${vp.viewport === 'desktop' ? 'Desktop' : 'Mobile'} ${vp.width}`,
    sizingH: 'FIXED',
    sizingV: 'FIXED',
    fills: bg ? [{ type: 'SOLID', color: bg }] : [],
    strokes: [],
    strokeWeights: [0, 0, 0, 0],
    radii: [0, 0, 0, 0],
    effects: [],
  }
}

/**
 * 把一個 RawNode 當成獨立的最外層畫出來（元件的 hover variant 等用）：座標相對自己，sizing 用 FIXED。
 * 跟整頁一樣先過濾隱藏節點、壓平單純 wrapper（最外層自己不壓平）；不看視窗寬度。
 */
export function convertSubtree(n: RawNode, images: Images): DrawFrame {
  const root = pruneTree(n, Number.POSITIVE_INFINITY)
  const base = {
    name: layerName(root), x: 0, y: 0, width: root.rect.width, height: root.rect.height,
    opacity: opacityOf(root), absolute: false, rawId: root.id, tag: root.tag,
    ...(root.motion ? { motion: root.motion } : {}),
  }
  // 傳 absolute = true 只是讓 convertFrame 給 FIXED sizing；節點本身的 absolute 取自 base（false）
  return convertFrame(root, root, null, true, images, base)
}

/**
 * 照 n（通常是蓋上 hover 樣式的 RawNode）重算節點的外觀：opacity、背景、外框、陰影、文字 run。
 * 結構、位置、尺寸、sizing 都不動（元件的 Hover variant 要跟 Default 同結構）。instance 原樣回傳。
 */
export function restyleNode<T extends DrawNode>(node: T, n: RawNode, images: Images): T {
  if (node.kind === 'instance') return node
  const out = { ...node, opacity: opacityOf(n) }
  if (out.kind === 'text' && n.text) out.runs = textRuns(n)
  if (out.kind === 'frame') {
    const { strokes, weights, effects } = strokesAndEffects(n.style)
    Object.assign(out, { fills: backgroundFills(n, images), strokes, strokeWeights: weights, effects })
  }
  return out
}

function collectRuns(node: DrawNode, out: Map<string, DrawDoc['fontsWanted'][number]>): void {
  if (node.kind === 'text') {
    for (const r of node.runs) {
      const key = `${r.families.join('|')}#${r.weight}#${r.italic}`
      if (!out.has(key)) out.set(key, { families: r.families, weight: r.weight, italic: r.italic })
    }
  } else if (node.kind === 'frame') {
    for (const c of node.children) collectRuns(c, out)
  }
}

export function toDrawDoc(doc: CaptureDoc, opts: { svgImages?: Record<string, string> } = {}): DrawDoc {
  const pages: DrawDoc['pages'] = []
  const fonts = new Map<string, DrawDoc['fontsWanted'][number]>()
  for (const key of ['desktop', 'mobile'] as const) {
    const vp = doc.viewports[key]
    if (!vp || !vp.ok) continue
    const root = toDrawFrame(vp, { assets: doc.images, svgs: opts.svgImages ?? {} })
    collectRuns(root, fonts)
    pages.push({ viewport: key, root })
  }
  const images: DrawDoc['images'] = {}
  for (const [id, a] of Object.entries(doc.images)) images[id] = { contentType: a.contentType, ok: a.ok }
  return { url: doc.url, capturedAt: doc.capturedAt, pages, images, fontsWanted: [...fonts.values()] }
}

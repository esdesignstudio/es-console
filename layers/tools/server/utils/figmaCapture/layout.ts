import type { DrawLayout, RawNode, Rect, Sizing } from '~~/layers/tools/shared/figma-capture/types'
import { parsePx } from './css'

/**
 * 插在 children[beforeIndex] 之前的實體 spacer frame（index 以 Figma 擺放順序計）。
 * size 為 frame 主軸尺寸；它是 Auto Layout 的一個子節點，兩側各吃一次 gap。
 */
export interface Spacer { beforeIndex: number; size: number }

export interface InferredLayout {
  layout: DrawLayout
  spacers: Spacer[]
  /** flowChildren 的索引，依 Figma 擺放順序（*-reverse 時反轉） */
  order: number[]
}

type Mode = DrawLayout['mode']
type Primary = DrawLayout['primaryAlign']
type Counter = DrawLayout['counterAlign']

const EPS = 1 // 量測值「相同」的容許誤差（px）

export function isOutOfFlow(n: RawNode): boolean {
  const pos = n.style.position
  const float = n.style.float ?? 'none'
  return pos === 'absolute' || pos === 'fixed' || float !== 'none'
}

// ---- 幾何小工具 ----
const mainStart = (r: Rect, m: Mode) => (m === 'HORIZONTAL' ? r.x : r.y)
const mainSize = (r: Rect, m: Mode) => (m === 'HORIZONTAL' ? r.width : r.height)
const counterStart = (r: Rect, m: Mode) => (m === 'HORIZONTAL' ? r.y : r.x)
const counterSize = (r: Rect, m: Mode) => (m === 'HORIZONTAL' ? r.height : r.width)

function unionRect(rects: Rect[]): Rect | null {
  if (!rects.length) return null
  const x = Math.min(...rects.map(r => r.x))
  const y = Math.min(...rects.map(r => r.y))
  const right = Math.max(...rects.map(r => r.x + r.width))
  const bottom = Math.max(...rects.map(r => r.y + r.height))
  return { x, y, width: right - x, height: bottom - y }
}

/** 子節點聯集框到父框的距離 [t, r, b, l]；無子節點時取 CSS padding。任一邊為負（溢出）→ null */
function measuredPadding(parent: RawNode, children: RawNode[]): DrawLayout['padding'] | null {
  const u = unionRect(children.map(c => c.rect))
  if (!u) {
    const s = parent.style
    return [parsePx(s['padding-top'] ?? ''), parsePx(s['padding-right'] ?? ''), parsePx(s['padding-bottom'] ?? ''), parsePx(s['padding-left'] ?? '')]
  }
  const p = parent.rect
  const pad: DrawLayout['padding'] = [u.y - p.y, p.x + p.width - (u.x + u.width), p.y + p.height - (u.y + u.height), u.x - p.x]
  return pad.some(v => v < -0.5) ? null : (pad.map(v => Math.max(0, v)) as DrawLayout['padding'])
}

/** 相鄰子節點主軸間距 */
const mainGaps = (children: RawNode[], m: Mode) =>
  children.slice(1).map((c, i) => mainStart(c.rect, m) - (mainStart(children[i]!.rect, m) + mainSize(children[i]!.rect, m)))

/** 依「下一個子節點比前一個還靠左」切列（HORIZONTAL wrap 用） */
function splitRows(children: RawNode[]): RawNode[][] {
  const rows: RawNode[][] = []
  let prev: RawNode | null = null
  for (const c of children) {
    if (!prev || c.rect.x < prev.rect.x + prev.rect.width - EPS) rows.push([c])
    else rows[rows.length - 1]!.push(c)
    prev = c
  }
  return rows
}

function wrapGaps(children: RawNode[]): { gap: number; counterGap: number } {
  const rows = splitRows(children)
  const colGaps = rows.flatMap(r => mainGaps(r, 'HORIZONTAL'))
  const rowBoxes = rows.map(r => unionRect(r.map(c => c.rect))!)
  const rowGaps = rowBoxes.slice(1).map((b, i) => b.y - (rowBoxes[i]!.y + rowBoxes[i]!.height))
  return { gap: colGaps.length ? Math.max(0, Math.min(...colGaps)) : 0, counterGap: rowGaps.length ? Math.max(0, Math.min(...rowGaps)) : 0 }
}

function justifyToPrimary(v: string | undefined, reverse: boolean): Primary {
  switch (v) {
    case 'center': return 'CENTER'
    case 'space-between': return 'SPACE_BETWEEN'
    case 'flex-end': case 'end': case 'right': return reverse ? 'MIN' : 'MAX'
    case 'flex-start': case 'start': case 'left': return reverse ? 'MAX' : 'MIN'
    // normal 在 *-reverse 也是從 main-start（右／下）開始排
    case 'normal': case undefined: return reverse ? 'MAX' : 'MIN'
    // space-around / space-evenly：以量測 gap 當 MIN
    default: return 'MIN'
  }
}

function alignToCounter(v: string | undefined, mode: Mode): Counter {
  switch (v) {
    case 'center': return 'CENTER'
    case 'flex-end': case 'end': return 'MAX'
    case 'baseline': case 'first baseline': return mode === 'HORIZONTAL' ? 'BASELINE' : 'MIN'
    default: return 'MIN'
  }
}

/** block 流：子節點左緣 / 中心 / 右緣一致性 */
function blockCounterAlign(children: RawNode[]): Counter | null {
  if (children.length <= 1) return 'MIN'
  const same = (f: (r: Rect) => number) => {
    const vals = children.map(c => f(c.rect))
    return Math.max(...vals) - Math.min(...vals) <= EPS
  }
  if (same(r => r.x)) return 'MIN'
  if (same(r => r.x + r.width / 2)) return 'CENTER'
  if (same(r => r.x + r.width)) return 'MAX'
  return null
}

/**
 * 由量測間距決定 gap 與 spacer。spacer 是實體子節點，兩側都有 gap：size = gaps[i] - 2*gap。
 * 若某處需要負尺寸（gap < gaps[i] < 2*gap）→ 改用 gap 0，每個 > 1px 的間距都放 size = gaps[i] 的 spacer。
 */
function gapAndSpacers(gaps: number[]): { gap: number; spacers: Spacer[] } {
  const gap = Math.max(0, Math.min(...gaps))
  const big = gaps.map((g, i) => ({ g, i })).filter(({ g }) => g - gap > 1)
  if (big.every(({ g }) => g - 2 * gap >= 0)) {
    return { gap, spacers: big.map(({ g, i }) => ({ beforeIndex: i + 1, size: g - 2 * gap })) }
  }
  return { gap: 0, spacers: gaps.flatMap((g, i) => (g > 1 ? [{ beforeIndex: i + 1, size: g }] : [])) }
}

/**
 * 推斷 Figma Auto Layout。幾何量測為準，CSS 只決定方向與對齊；
 * 推出的結果必須通過 reproducesLayout，否則回 null（呼叫端退回絕對座標）。
 */
export function inferLayout(parent: RawNode, flowChildren: RawNode[]): InferredLayout | null {
  const s = parent.style
  const display = s.display ?? 'block'
  let mode: Mode
  let primaryAlign: Primary = 'MIN'
  let counterAlign: Counter = 'MIN'
  let wrap = false
  let order = flowChildren.map((_, i) => i)

  if (display === 'flex' || display === 'inline-flex') {
    const dir = s['flex-direction'] ?? 'row'
    const reverse = dir.endsWith('-reverse')
    mode = dir.startsWith('row') ? 'HORIZONTAL' : 'VERTICAL'
    if (reverse) order = order.reverse()
    const fw = s['flex-wrap'] ?? 'nowrap'
    if (fw === 'wrap-reverse') return null
    // 只排成一列的 wrap 視覺上等於 nowrap；照樣開 wrap 的話，寬度的小數誤差會讓 Figma 把最後一個擠到下一列
    wrap = mode === 'HORIZONTAL' && fw === 'wrap'
      && splitRows(order.map(i => flowChildren[i]!)).length > 1
    primaryAlign = justifyToPrimary(s['justify-content'], reverse)
    counterAlign = alignToCounter(s['align-items'], mode)
  } else if (display === 'block' || display === 'flow-root' || display === 'list-item') {
    mode = 'VERTICAL'
    const ordered = order.map(i => flowChildren[i]!)
    if (mainGaps(ordered, 'VERTICAL').some(g => g < -0.5)) return null
    const ca = blockCounterAlign(ordered)
    if (!ca) return null
    counterAlign = ca
  } else if (display === 'grid' || display === 'inline-grid') {
    mode = 'HORIZONTAL'
    wrap = true
    const widths = flowChildren.map(c => c.rect.width)
    if (widths.length && Math.max(...widths) - Math.min(...widths) > EPS) return null
    const rows = splitRows(flowChildren)
    if (rows.some(r => r.some(c => Math.abs(c.rect.y - r[0]!.rect.y) > EPS))) return null
  } else {
    return null
  }

  const children = order.map(i => flowChildren[i]!)
  const padding = measuredPadding(parent, children)
  if (!padding) return null

  let gap = 0
  let counterGap = 0
  let spacers: Spacer[] = []
  if (wrap) {
    ;({ gap, counterGap } = wrapGaps(children))
  } else {
    const gaps = mainGaps(children, mode)
    if (gaps.some(g => g < -0.5)) return null
    if (primaryAlign !== 'SPACE_BETWEEN' && gaps.length) {
      ;({ gap, spacers } = gapAndSpacers(gaps))
    }
  }

  const layout: DrawLayout = { mode, gap, padding, primaryAlign, counterAlign, wrap, counterGap }
  if (!reproducesLayout(parent, children, layout, spacers)) return null
  return { layout, spacers, order }
}

const alignOffset = (free: number, a: Primary | Counter) => (a === 'CENTER' ? free / 2 : a === 'MAX' ? free : 0)

/**
 * 依 Figma Auto Layout 規則（spacer、wrap 換列、對齊）重算每個子節點位置，與量測比對。
 * children 為 Figma 擺放順序；子節點尺寸取量測值（FIXED），父層尺寸取量測值。
 * BASELINE 無法從 rect 推算文字基線，以 MIN 驗證（保守）。
 */
export function reproducesLayout(parent: RawNode, children: RawNode[], layout: DrawLayout, spacers: Spacer[], tolerancePx = 2): boolean {
  const [pt, pr, pb, pl] = layout.padding
  const P = parent.rect
  const inner: Rect = { x: P.x + pl, y: P.y + pt, width: P.width - pl - pr, height: P.height - pt - pb }
  const m = layout.mode
  const innerMain = mainSize(inner, m)
  const innerCounter = counterSize(inner, m)

  // Figma 子節點序列：spacer frame（交叉軸 FILL，不影響列高）與實際子節點
  type Item = { main: number; counter: number; child: number | null }
  const items: Item[] = []
  children.forEach((c, i) => {
    for (const sp of spacers) if (sp.beforeIndex === i) items.push({ main: sp.size, counter: 0, child: null })
    items.push({ main: mainSize(c.rect, m), counter: counterSize(c.rect, m), child: i })
  })

  // 列：非 wrap 時只有一列
  const rows: Item[][] = []
  if (layout.wrap && m === 'HORIZONTAL') {
    let cur: Item[] = []
    let used = 0
    for (const it of items) {
      const need = cur.length ? used + layout.gap + it.main : it.main
      if (cur.length && need > innerMain + 0.5) {
        rows.push(cur)
        cur = [it]
        used = it.main
      } else {
        cur.push(it)
        used = need
      }
    }
    if (cur.length) rows.push(cur)
  } else if (items.length) {
    rows.push(items)
  }

  const rowCounter = rows.map(r => Math.max(0, ...r.map(it => it.counter)))
  const rowsTotal = rowCounter.reduce((a, b) => a + b, 0) + layout.counterGap * Math.max(0, rows.length - 1)
  let counterCursor = counterStart(inner, m) + (rows.length > 1 ? alignOffset(innerCounter - rowsTotal, layout.counterAlign) : 0)
  const counterA = layout.counterAlign === 'BASELINE' ? 'MIN' : layout.counterAlign
  const expected: { main: number; counter: number }[] = new Array(children.length)

  rows.forEach((row, ri) => {
    const sumSizes = row.reduce((a, it) => a + it.main, 0)
    let spacing = layout.gap
    let cursor = mainStart(inner, m)
    if (layout.primaryAlign === 'SPACE_BETWEEN') {
      spacing = row.length > 1 ? (innerMain - sumSizes) / (row.length - 1) : 0
    } else {
      cursor += alignOffset(innerMain - (sumSizes + layout.gap * (row.length - 1)), layout.primaryAlign)
    }
    // 單列時交叉軸以整個內框為基準；多列時以列高為基準
    const lineSize = rows.length > 1 ? rowCounter[ri]! : innerCounter
    row.forEach((it, k) => {
      if (k > 0) cursor += spacing
      if (it.child !== null) expected[it.child] = { main: cursor, counter: counterCursor + alignOffset(lineSize - it.counter, counterA) }
      cursor += it.main
    })
    counterCursor += rowCounter[ri]! + layout.counterGap
  })

  return children.every((c, i) => {
    const e = expected[i]!
    return Math.abs(mainStart(c.rect, m) - e.main) <= tolerancePx && Math.abs(counterStart(c.rect, m) - e.counter) <= tolerancePx
  })
}

/** 子節點在父層主軸／交叉軸是否 FILL 寬度 */
function fillsWidth(child: RawNode, parent: RawNode, parentLayout: DrawLayout): boolean {
  if (child.text) return false
  if (parentLayout.mode === 'VERTICAL') {
    const contentW = parent.rect.width - parentLayout.padding[1] - parentLayout.padding[3]
    return Math.abs(child.rect.width - contentW) <= EPS
  }
  if (parentLayout.wrap || parsePx(child.style['flex-grow'] ?? '0') <= 0) return false
  // Figma 會把剩餘空間均分給所有 FILL 子節點；CSS 依 flex-basis 分配。只有寬度一致時才能重現。
  const growers = parent.children.filter(c => !isOutOfFlow(c) && parsePx(c.style['flex-grow'] ?? '0') > 0)
  return growers.every(g => Math.abs(g.rect.width - child.rect.width) <= EPS)
}

export function inferSizing(child: RawNode, parent: RawNode, parentLayout: DrawLayout | null, childLayout: DrawLayout | null): { h: Sizing; v: Sizing } {
  if (!parentLayout) return { h: 'FIXED', v: 'FIXED' }
  if (child.text) return { h: 'FIXED', v: 'HUG' }

  let h: Sizing = fillsWidth(child, parent, parentLayout) ? 'FILL' : 'FIXED'
  let v: Sizing = 'FIXED'

  if (childLayout) {
    const [pt, pr, pb, pl] = childLayout.padding
    const flow = child.children.filter(c => !isOutOfFlow(c))
    const u = unionRect(flow.map(c => c.rect)) ?? { x: 0, y: 0, width: 0, height: 0 }
    const sb = childLayout.primaryAlign === 'SPACE_BETWEEN'
    // HUG 父層裡放 FILL 子層會互相依賴，Figma 無法重現 → 該軸不 HUG
    const hasFillChild = flow.some(gc => fillsWidth(gc, child, childLayout))
    const hugW = Math.abs(child.rect.width - (pl + pr + u.width)) <= EPS
      && !hasFillChild
      && !(childLayout.mode === 'HORIZONTAL' && (sb || childLayout.wrap))
    const hugH = Math.abs(child.rect.height - (pt + pb + u.height)) <= EPS
      && !(childLayout.mode === 'VERTICAL' && sb)
    if (h !== 'FILL' && hugW) h = 'HUG'
    if (hugH) v = 'HUG'
  }
  return { h, v }
}

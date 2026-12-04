import type { RawNode, Rect } from '~~/layers/tools/shared/figma-capture/types'
import { parseColor, parsePx } from './css'
import { isMeaningfulClass } from './naming'

/** 只看樣式：背景色、背景圖、外框、陰影（不含文字 / 圖片 / SVG 內容）。 */
export function hasBoxVisuals(n: RawNode): boolean {
  const s = n.style
  const bg = parseColor(s['background-color'] ?? '')
  if (bg && bg.a > 0) return true
  const bgImage = s['background-image']
  if (bgImage && bgImage !== 'none') return true
  for (const side of ['top', 'right', 'bottom', 'left']) {
    if (parsePx(s[`border-${side}-width`] ?? '0px') > 0) return true
  }
  const shadow = s['box-shadow']
  return !!(shadow && shadow !== 'none')
}

export function hasVisuals(n: RawNode): boolean {
  if (hasBoxVisuals(n)) return true
  return !!(n.image || n.svg || n.text)
}

const clips = (n: RawNode): boolean => {
  const o = n.style['overflow']
  return o === 'hidden' || o === 'clip'
}

function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  return {
    x, y,
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y),
  }
}

function outside(r: Rect, c: Rect): boolean {
  return r.x >= c.x + c.width || r.x + r.width <= c.x || r.y >= c.y + c.height || r.y + r.height <= c.y
}

function isHidden(n: RawNode): boolean {
  const s = n.style
  if (s['display'] === 'none' || s['visibility'] === 'hidden') return true
  const op = s['opacity']
  return op !== undefined && parseFloat(op) <= 0
}

const closeTo = (a: Rect, b: Rect): boolean =>
  Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1
  && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1

function canFlatten(n: RawNode): boolean {
  if (n.children.length !== 1 || hasVisuals(n)) return false
  const s = n.style
  if ((s['overflow'] ?? 'visible') !== 'visible') return false
  if (parseFloat(s['opacity'] ?? '1') !== 1) return false   // 不能吞掉半透明
  for (const side of ['top', 'right', 'bottom', 'left']) {
    if (parsePx(s[`padding-${side}`] ?? '0px') !== 0) return false
  }
  return closeTo(n.rect, n.children[0]!.rect)
}

function prune(n: RawNode, clip: Rect | null, viewportWidth: number, isRoot: boolean): RawNode | null {
  if (isHidden(n)) return null
  if (!isRoot && clip && outside(n.rect, clip)) return null
  const childClip = clips(n) ? (clip ? intersect(clip, n.rect) : n.rect) : clip
  const children: RawNode[] = []
  for (const c of n.children) {
    const p = prune(c, childClip, viewportWidth, false)
    if (p) children.push(p)
  }
  const out: RawNode = { ...n, children }
  if (!isRoot && children.length === 0) {
    // 畫面外或零尺寸只在沒有留下的子孫時才刪：0×0 wrapper 裡的 fixed header 要保留
    if (n.rect.x >= viewportWidth || n.rect.x + n.rect.width <= 0) return null
    if (n.rect.width === 0 || n.rect.height === 0) return null
    if (!hasVisuals(out)) return null
  }
  if (canFlatten(out)) {
    const child = children[0]!
    const inherited = out.classList.filter(c => isMeaningfulClass(c) && !child.classList.includes(c))
    return { ...child, classList: [...inherited, ...child.classList] }
  }
  return out
}

/** 回傳新樹（不改原樹）：移除不可見節點、壓平單純 wrapper。 */
export function pruneTree(root: RawNode, viewportWidth: number): RawNode {
  return prune(root, null, viewportWidth, true) ?? { ...root, children: [] }
}

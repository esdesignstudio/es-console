// 與 Figma 無關的純函式（Vitest 直接測：test/figma-capture/plugin-pure.test.ts）。
// 只用到 @figma/plugin-typings 的「型別」，執行期不碰 figma 全域。
import type { DrawEffect, DrawFrame, DrawNode, DrawPaint, DrawTextRun, RGBA, Sizing, ViewportKey } from '../../../layers/tools/shared/figma-capture/types'

export const IMAGE_PLACEHOLDER: SolidPaint = { type: 'SOLID', color: { r: 0.85, g: 0.85, b: 0.85 }, opacity: 1 }

// ---- 漸層 ----

/**
 * DrawPaint 漸層 → Figma `gradientTransform`（節點正規化座標 → 漸層空間；線性漸層沿 u 軸由 0 到 1）。
 * 線性：CSS 角度（0deg = to top，順時針），漸層線長 = |w·sinθ| + |h·cosθ|，與 CSS 一樣角落剛好是 0% / 100%。
 * 放射：置中、半徑到四角（CSS 預設 farthest-corner）。
 */
export function gradientTransform(type: 'GRADIENT_LINEAR' | 'GRADIENT_RADIAL', angleDeg: number, w: number, h: number): Transform {
  if (type === 'GRADIENT_RADIAL') {
    const k = Math.SQRT1_2
    return [[k, 0, 0.5 - 0.5 * k], [0, k, 0.5 - 0.5 * k]]
  }
  const W = Math.max(w, 0.01)
  const H = Math.max(h, 0.01)
  const rad = (angleDeg * Math.PI) / 180
  const s = Math.sin(rad)
  const c = Math.cos(rad)
  const L = Math.abs(W * s) + Math.abs(H * c)
  return [
    [(W * s) / L, (-H * c) / L, 0.5 - (W * s - H * c) / (2 * L)],
    [(W * c) / L, (H * s) / L, 0.5 - (W * c + H * s) / (2 * L)],
  ]
}

/**
 * 只畫在節點裡一塊範圍（box = 相對節點的 x y w h）的漸層：先算 box 自己的 gradientTransform，再接上「節點 → box」的座標換算。
 * 給漸層字用（Figma 的文字填色以整個文字節點為範圍，網頁的 background-clip: text 以那段字的元素框為範圍）。
 */
export function boxedGradientTransform(
  type: 'GRADIENT_LINEAR' | 'GRADIENT_RADIAL', angleDeg: number, w: number, h: number, box: [number, number, number, number],
): Transform {
  const [bx, by, bw0, bh0] = box
  const bw = Math.max(bw0, 0.01)
  const bh = Math.max(bh0, 0.01)
  const [[a, b, c], [d, e, f]] = gradientTransform(type, angleDeg, bw, bh)
  const W = Math.max(w, 0.01)
  const H = Math.max(h, 0.01)
  const sx = W / bw, sy = H / bh, tx = -bx / bw, ty = -by / bh
  return [
    [a * sx, b * sy, a * tx + b * ty + c],
    [d * sx, e * sy, d * tx + e * ty + f],
  ]
}

// ---- 擺放位置 ----

/** 匯入到既有頁面時，新內容放在現有內容的右邊（或下面）隔 gap；頁面是空的就從 0 開始。 */
export function nextFreeOffset(nodes: { start: number; size: number }[], gap: number): number {
  if (!nodes.length) return 0
  return Math.max(...nodes.map(n => n.start + n.size)) + gap
}

// ---- Paint / Effect ----

export function solidPaint(c: RGBA): SolidPaint {
  return { type: 'SOLID', color: { r: c.r, g: c.g, b: c.b }, opacity: c.a }
}

/** IMAGE 在還沒拿到 imageHash 前回傳灰色 placeholder。 */
export function toFigmaPaint(p: DrawPaint, w: number, h: number, imageHash?: string): Paint {
  switch (p.type) {
    case 'SOLID':
      return solidPaint(p.color)
    case 'GRADIENT_LINEAR':
    case 'GRADIENT_RADIAL':
      return {
        type: p.type,
        gradientTransform: gradientTransform(p.type, p.angleDeg, w, h),
        gradientStops: p.stops.map(s => ({ position: s.position, color: { ...s.color } })),
      }
    case 'IMAGE':
      return imageHash ? { type: 'IMAGE', imageHash, scaleMode: p.scaleMode } : IMAGE_PLACEHOLDER
  }
}

/** 文字一段 run 的填色：漸層字照 paintBox 對齊，其餘用純色。 */
export function textPaint(r: Pick<DrawTextRun, 'color' | 'paint' | 'paintBox'>, w: number, h: number): Paint {
  const p = r.paint
  if (p && (p.type === 'GRADIENT_LINEAR' || p.type === 'GRADIENT_RADIAL')) {
    return {
      type: p.type,
      gradientTransform: r.paintBox ? boxedGradientTransform(p.type, p.angleDeg, w, h, r.paintBox) : gradientTransform(p.type, p.angleDeg, w, h),
      gradientStops: p.stops.map(s => ({ position: s.position, color: { ...s.color } })),
    }
  }
  return solidPaint(r.color)
}

export function toFigmaEffect(e: DrawEffect): Effect {
  const base = {
    color: { ...e.color }, offset: { x: e.x, y: e.y }, radius: e.blur, spread: e.spread,
    visible: true, blendMode: 'NORMAL' as const,
  }
  return e.type === 'DROP_SHADOW'
    ? { type: 'DROP_SHADOW', ...base, showShadowBehindNode: false }
    : { type: 'INNER_SHADOW', ...base }
}

// ---- Sizing ----

/** Figma 限制：FILL 只能用在 Auto Layout 父層裡的 flow 子節點；HUG 只能用在有 layout 的 frame 或文字。 */
export function effectiveSizing(want: Sizing, ctx: { parentHasLayout: boolean; absolute: boolean; canHug: boolean }): Sizing {
  if (want === 'FILL') return ctx.parentHasLayout && !ctx.absolute ? 'FILL' : 'FIXED'
  if (want === 'HUG') return ctx.canHug ? 'HUG' : 'FIXED'
  return 'FIXED'
}

// ---- 版本 ----

export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0)
  const pb = b.split('.').map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}

export function versionStatus(local: string, server: { latest: string; minSupported: string }): 'ok' | 'outdated' | 'unsupported' {
  if (compareVersions(local, server.minSupported) < 0) return 'unsupported'
  if (compareVersions(local, server.latest) < 0) return 'outdated'
  return 'ok'
}

// ---- 圖片 ----

/** Figma `createImage` 只吃 PNG / JPEG / GIF；其他格式（WebP、SVG…）回傳 null，由 UI 轉成 PNG。 */
export function sniffImageType(b: Uint8Array): 'image/png' | 'image/jpeg' | 'image/gif' | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif'
  return null
}

/** Figma 圖片長邊上限 4096px：超過就等比縮小。 */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number; scale: number } {
  const scale = Math.min(1, max / Math.max(width, height))
  return { width: Math.round(width * scale), height: Math.round(height * scale), scale }
}

/**
 * 圖片階段的進度帳：哪些要下載、哪些已回來；逾時時 expire() 交出還沒回來的，之後再回來的一律忽略。
 * done 一開始就含「本來就失敗（ok:false）不下載」的圖，進度條才不會停在未滿。
 */
export class ImageWait {
  readonly total: number
  readonly requested: string[]
  readonly preFailed: string[]
  private pending: Set<string>

  constructor(ids: Iterable<string>, isFailed: (id: string) => boolean) {
    const all = [...ids]
    this.total = all.length
    this.preFailed = all.filter(isFailed)
    this.requested = all.filter(id => !isFailed(id))
    this.pending = new Set(this.requested)
  }

  get done(): number { return this.total - this.pending.size }
  get finished(): boolean { return this.pending.size === 0 }

  /** 回傳 true = 這張確實在等、現在算完成。 */
  settle(id: string): boolean { return this.pending.delete(id) }

  expire(): string[] {
    const rest = [...this.pending]
    this.pending.clear()
    return rest
  }
}

// ---- 命名 ----

/** Figma 外掛沙箱沒有 URL()，用正規式取 hostname。 */
export function hostnameOf(url: string): string {
  const m = url.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^:/?#]+)/i)
  return m ? m[1]! : url
}

const pad = (n: number) => String(n).padStart(2, '0')

export function formatDateTime(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function pageName(url: string, d: Date): string {
  return `${hostnameOf(url)} ${formatDateTime(d)}`
}

/**
 * 變數集合 / 樣式資料夾名稱：沒被用過就用 base；同一個檔案第二次匯入時加上日期（`Colors (10/28 14:30)`），
 * 這個也被用過再加 ` 2`、` 3`，不覆蓋前一次的。
 */
export function collectionLabel(base: string, existing: string[], now: Date): string {
  const used = new Set(existing)
  if (!used.has(base)) return base
  const dated = `${base} (${pad(now.getMonth() + 1)}/${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())})`
  if (!used.has(dated)) return dated
  let n = 2
  while (used.has(`${dated} ${n}`)) n++
  return `${dated} ${n}`
}

/** 文字樣式名稱：viewport 為 null（有 Desktop / Mobile 兩個 mode）用原名；fallback 模式桌機、手機各一組，加 `Desktop/`、`Mobile/`。 */
export function textStyleName(name: string, viewport: ViewportKey | null): string {
  if (!viewport) return name
  return `${viewport === 'desktop' ? 'Desktop' : 'Mobile'}/${name}`
}

// ---- 元件 ----

/** 覆寫的 index path：`'0.2.1'` → `[0, 2, 1]`；有任何一段不是非負整數就回傳 `[]`。 */
export function splitPath(path: string): number[] {
  const parts = path.split('.')
  if (!parts.every(p => /^\d+$/.test(p))) return []
  return parts.map(Number)
}

/**
 * 照覆寫的 index path 同時走 Figma 節點（instance.children）與主元件的 Draw 樹；
 * 路徑經過巢狀實例時，Draw 樹換成它的主元件（Figma 這邊 instance.children 就是主元件的子層）。
 * 任何一層對不上（主元件找不到、index 超出範圍、節點沒有子層）就回傳 null。
 */
export function locateOverride<N extends { type: string; children?: readonly N[] }>(
  inst: N,
  root: DrawFrame | undefined,
  steps: number[],
  master: (componentId: string, viewport: ViewportKey) => DrawFrame | undefined,
): { node: N; draw: DrawNode } | null {
  if (!root || !steps.length) return null
  let node: N = inst
  let draw: DrawNode = root
  for (const i of steps) {
    if (draw.kind === 'instance') {
      const r = master(draw.componentId, draw.variant.viewport)
      if (!r) return null
      draw = r
    }
    if (draw.kind !== 'frame' || !node.children) return null
    const nextDraw: DrawNode | undefined = draw.children[i]
    const nextNode: N | undefined = node.children[i]
    if (!nextDraw || !nextNode) return null
    draw = nextDraw
    node = nextNode
  }
  return { node, draw }
}

/** 名稱重複時依序加 " 2"、" 3"（跟伺服器端元件組命名同一套規則）；回傳的名稱會加進 used。 */
export function uniqueName(name: string, used: Set<string>): string {
  let out = name
  for (let k = 2; used.has(out); k++) out = `${name} ${k}`
  used.add(out)
  return out
}

/** 元件組裡 variant 的名稱（Figma 用 `屬性=值, 屬性=值` 當 variant 屬性）。 */
export function variantName(v: { viewport: ViewportKey; state: 'Default' | 'Hover' }): string {
  return `Viewport=${v.viewport === 'desktop' ? 'Desktop' : 'Mobile'}, State=${v.state}`
}

/**
 * Default variant 上的原型互動：While hovering（API 叫 ON_HOVER）→ Change to 同組的 Hover variant。
 * 有 CSS transition 時長就用 Smart animate，否則立即切換（transition = null）。
 */
export function hoverReaction(destinationId: string, transitionMs?: number): Reaction {
  const transition: Transition | null = transitionMs
    ? { type: 'SMART_ANIMATE', easing: { type: 'EASE_OUT' }, duration: transitionMs / 1000 }
    : null
  return {
    trigger: { type: 'ON_HOVER' },
    actions: [{ type: 'NODE', destinationId, navigation: 'CHANGE_TO', transition, preserveScrollPosition: false }],
  }
}

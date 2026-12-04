import type { DrawEffect, DrawPaint, RGBA } from '~~/layers/tools/shared/figma-capture/types'

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

/** 依頂層逗號切字串（括號與引號內的逗號不切） */
function splitTopLevel(v: string, sep = ','): string[] {
  const out: string[] = []
  let depth = 0
  let quote = ''
  let cur = ''
  for (const ch of v) {
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    if (!quote && depth === 0 && ch === sep) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

function parseAlpha(s: string | undefined): number {
  if (s === undefined) return 1
  const n = s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s)
  return Number.isNaN(n) ? 1 : clamp01(n)
}

function srgbEncode(c: number): number {
  const a = Math.abs(c)
  const v = a <= 0.0031308 ? 12.92 * a : 1.055 * Math.pow(a, 1 / 2.4) - 0.055
  return clamp01(Math.sign(c) * v)
}

function oklabToRgba(L: number, a: number, b: number, alpha: number): RGBA {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3
  return {
    r: srgbEncode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: srgbEncode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: srgbEncode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
    a: alpha,
  }
}

/** 取函式參數（支援逗號、空白與 `/` alpha 語法） */
function fnArgs(inner: string): { parts: string[]; alpha?: string } {
  const [main = '', alpha] = inner.split('/').map(s => s.trim())
  const parts = main.includes(',') ? main.split(',').map(s => s.trim()) : main.split(/\s+/).filter(Boolean)
  if (!alpha && parts.length === 4 && main.includes(',')) return { parts: parts.slice(0, 3), alpha: parts[3] }
  return { parts, alpha }
}

const NAMED: Record<string, [number, number, number]> = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0], blue: [0, 0, 255],
  yellow: [255, 255, 0], gray: [128, 128, 128], grey: [128, 128, 128], orange: [255, 165, 0],
  purple: [128, 0, 128], pink: [255, 192, 203], cyan: [0, 255, 255], magenta: [255, 0, 255],
}

export function parseColor(v: string): RGBA | null {
  const s = v.trim().toLowerCase()
  if (!s) return null
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  if (NAMED[s]) {
    const [r, g, b] = NAMED[s]
    return { r: r / 255, g: g / 255, b: b / 255, a: 1 }
  }
  if (s.startsWith('#')) {
    let h = s.slice(1)
    if (!/^[0-9a-f]+$/.test(h)) return null
    if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join('')
    if (h.length !== 6 && h.length !== 8) return null
    return {
      r: parseInt(h.slice(0, 2), 16) / 255,
      g: parseInt(h.slice(2, 4), 16) / 255,
      b: parseInt(h.slice(4, 6), 16) / 255,
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    }
  }
  const m = s.match(/^(rgba?|oklch|oklab|color)\((.*)\)$/)
  if (!m) return null
  const fn = m[1]
  const { parts, alpha } = fnArgs(m[2]!)
  const num = (p: string | undefined, pctScale = 1) => {
    if (p === undefined || p === 'none') return NaN
    return p.endsWith('%') ? (parseFloat(p) / 100) * pctScale : parseFloat(p)
  }
  if (fn === 'rgb' || fn === 'rgba') {
    if (parts.length < 3) return null
    const ch = parts.slice(0, 3).map(p => (p.endsWith('%') ? (parseFloat(p) / 100) * 255 : parseFloat(p)))
    if (ch.some(Number.isNaN)) return null
    return { r: clamp01(ch[0]! / 255), g: clamp01(ch[1]! / 255), b: clamp01(ch[2]! / 255), a: parseAlpha(alpha) }
  }
  if (fn === 'oklch') {
    const L = num(parts[0]), C = num(parts[1], 0.4), H = parseFloat(parts[2] ?? '0') || 0
    if (Number.isNaN(L) || Number.isNaN(C)) return null
    const rad = (H * Math.PI) / 180
    return oklabToRgba(L, C * Math.cos(rad), C * Math.sin(rad), parseAlpha(alpha))
  }
  if (fn === 'oklab') {
    const L = num(parts[0]), a = num(parts[1], 0.4), b = num(parts[2], 0.4)
    if ([L, a, b].some(Number.isNaN)) return null
    return oklabToRgba(L, a, b, parseAlpha(alpha))
  }
  // color(srgb r g b / a)
  if (parts[0] === 'srgb' && parts.length >= 4) {
    const ch = parts.slice(1, 4).map(p => num(p))
    if (ch.some(Number.isNaN)) return null
    return { r: clamp01(ch[0]!), g: clamp01(ch[1]!), b: clamp01(ch[2]!), a: parseAlpha(alpha) }
  }
  return null
}

export function parsePx(v: string): number {
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : 0
}

export function parseBoxShadow(v: string): DrawEffect[] {
  if (!v || v.trim() === 'none') return []
  const effects: DrawEffect[] = []
  for (const layer of splitTopLevel(v)) {
    const tokens = splitTopLevel(layer, ' ')
    let inset = false
    let color: RGBA | null = null
    const nums: number[] = []
    for (const t of tokens) {
      if (t === 'inset') inset = true
      else if (/^-?[\d.]+(px)?$/.test(t)) nums.push(parsePx(t))
      else color = parseColor(t) ?? color
    }
    if (nums.length < 2) continue
    effects.push({
      type: inset ? 'INNER_SHADOW' : 'DROP_SHADOW',
      color: color ?? { r: 0, g: 0, b: 0, a: 1 },
      x: nums[0]!, y: nums[1]!, blur: nums[2] ?? 0, spread: nums[3] ?? 0,
    })
  }
  return effects
}

const SIDE_ANGLE: Record<string, number> = {
  'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270,
  'to top right': 45, 'to right top': 45, 'to bottom right': 135, 'to right bottom': 135,
  'to bottom left': 225, 'to left bottom': 225, 'to top left': 315, 'to left top': 315,
}

export function parseGradient(v: string): DrawPaint | null {
  const m = v.trim().match(/^(repeating-)?(linear|radial)-gradient\((.*)\)$/s)
  if (!m) return null
  const isLinear = m[2] === 'linear'
  const args = splitTopLevel(m[3]!)
  let angleDeg = 180
  const first = args[0] ?? ''
  const isConfig = isLinear
    ? /^(-?[\d.]+(deg|turn|rad|grad)|to\s)/.test(first)
    : /^(circle|ellipse|closest|farthest|at\s|[\d.]+(px|%))/.test(first)
  if (isConfig) {
    args.shift()
    if (isLinear) {
      const f = first.toLowerCase()
      const a = f.match(/^(-?[\d.]+)(deg|turn|rad|grad)$/)
      if (a) {
        const n = parseFloat(a[1]!)
        angleDeg = a[2] === 'turn' ? n * 360 : a[2] === 'rad' ? (n * 180) / Math.PI : a[2] === 'grad' ? n * 0.9 : n
      } else angleDeg = SIDE_ANGLE[f.replace(/\s+/g, ' ')] ?? 180
    }
  }
  const raw: { color: RGBA; position?: number }[] = []
  for (const arg of args) {
    // 色彩函式可能含空白；位置百分比在最後
    const pm = arg.match(/^(.*?)\s+(-?[\d.]+%)$/s)
    const colorStr = pm ? pm[1]! : arg
    const color = parseColor(colorStr)
    if (!color) continue
    raw.push({ color, position: pm ? parseFloat(pm[2]!) / 100 : undefined })
  }
  if (raw.length < 2) return null
  const last = raw.length - 1
  if (raw[0]!.position === undefined) raw[0]!.position = 0
  if (raw[last]!.position === undefined) raw[last]!.position = 1
  // 無位置的 stop：在前後有位置的 stop 之間平均分配
  let i = 0
  while (i < raw.length) {
    if (raw[i]!.position !== undefined) { i++; continue }
    let j = i
    while (raw[j]!.position === undefined) j++
    const a = raw[i - 1]!.position!, b = raw[j]!.position!
    for (let k = i; k < j; k++) raw[k]!.position = a + ((b - a) * (k - i + 1)) / (j - i + 1)
    i = j
  }
  let stops = raw.map(r => ({ position: clamp01(r.position!), color: r.color }))
  // 外掛的放射漸層一律延伸到四角（farthest-corner）。置中的橢圓 closest-side / farthest-side 剛好小 √2 倍：
  // 停駐點等比縮小、外圈補最後的顏色，邊緣才會跟網頁一樣淡到底（光暈不會變成硬邊方塊）
  const cfg = isConfig ? first.toLowerCase() : ''
  if (!isLinear && /\b(closest|farthest)-side\b/.test(cfg) && !/\bcircle\b/.test(cfg) && (!/\bat\b/.test(cfg) || /\bat\s+(center|50%\s+50%)\s*$/.test(cfg))) {
    stops = stops.map(st => ({ ...st, position: st.position * Math.SQRT1_2 }))
    stops.push({ position: 1, color: stops[stops.length - 1]!.color })
  }
  return { type: isLinear ? 'GRADIENT_LINEAR' : 'GRADIENT_RADIAL', angleDeg, stops }
}

export function parseBackgroundLayers(v: string): string[] {
  if (!v || v.trim() === 'none') return []
  return splitTopLevel(v)
}

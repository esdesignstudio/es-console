import type { DrawColorToken, DrawFrame, DrawNode, RGBA } from '~~/layers/tools/shared/figma-capture/types'
import { oklabDistance, toOklch } from './colorMath'

type UseKind = 'text' | 'background' | 'border' | 'shadow'
interface Use { color: RGBA; kind: UseKind; apply: (id: string) => void }
interface Cluster { rep: RGBA; members: Use[]; uses: Record<UseKind, number>; count: number }

const MAX_TOKENS = 32
const START_THRESHOLD = 0.02
const MAX_THRESHOLD = 0.06
const THRESHOLD_STEP = 0.01
const ALPHA_TOLERANCE = 0.05
const OPAQUE_ALPHA = 0.99
const BRAND_CHROMA = 0.08

const key = (c: RGBA) => `${c.r.toFixed(4)},${c.g.toFixed(4)},${c.b.toFixed(4)},${c.a.toFixed(3)}`

/** 走訪 frame 樹收集所有顏色用途（含實例覆寫的文字 run）；不進 svg / image，不收漸層與圖片 */
function collect(roots: DrawFrame[]): Use[] {
  const out: Use[] = []
  const add = (color: RGBA, kind: UseKind, apply: (id: string) => void) => {
    if (color.a > 0) out.push({ color, kind, apply })   // 全透明不值得建變數
  }
  const walk = (n: DrawNode) => {
    if (n.kind === 'frame') {
      for (const p of n.fills) if (p.type === 'SOLID') add(p.color, 'background', id => { p.colorToken = id })
      for (const p of n.strokes) if (p.type === 'SOLID') add(p.color, 'border', id => { p.colorToken = id })
      for (const e of n.effects) add(e.color, 'shadow', id => { e.colorToken = id })
      n.children.forEach(walk)
    } else if (n.kind === 'text') {
      for (const r of n.runs) if (!r.paint) add(r.color, 'text', id => { r.colorToken = id })
    } else if (n.kind === 'instance') {
      // 實例覆寫的文字 run 不在任何 frame 樹裡，要從實例這裡進去
      for (const o of Object.values(n.overrides)) for (const r of o.runs ?? []) if (!r.paint) add(r.color, 'text', id => { r.colorToken = id })
    }
  }
  roots.forEach(walk)
  return out
}

function cluster(uses: Use[], threshold: number): Cluster[] {
  // 先依原色分組、依次數排序；最多的原色先成為代表色
  const byColor = new Map<string, { color: RGBA; uses: Use[] }>()
  for (const u of uses) {
    const k = key(u.color)
    const g = byColor.get(k)
    if (g) g.uses.push(u)
    else byColor.set(k, { color: u.color, uses: [u] })
  }
  const groups = [...byColor.values()].sort((a, b) => b.uses.length - a.uses.length)
  const clusters: Cluster[] = []
  for (const g of groups) {
    const opaque = g.color.a >= OPAQUE_ALPHA
    const hit = clusters.find((c) => {
      const cOpaque = c.rep.a >= OPAQUE_ALPHA
      if (opaque !== cOpaque) return false
      if (!opaque && Math.abs(c.rep.a - g.color.a) > ALPHA_TOLERANCE) return false
      return oklabDistance(c.rep, g.color) <= threshold
    })
    const target = hit ?? { rep: g.color, members: [], uses: { text: 0, background: 0, border: 0, shadow: 0 }, count: 0 }
    if (!hit) clusters.push(target)
    for (const u of g.uses) { target.members.push(u); target.uses[u.kind]++; target.count++ }
  }
  return clusters
}

const HUES: [number, string][] = [
  [20, 'Pink'], [45, 'Red'], [70, 'Orange'], [100, 'Yellow'], [160, 'Green'],
  [215, 'Teal'], [250, 'Blue'], [290, 'Indigo'], [330, 'Purple'], [360, 'Pink'],
]
/** 色相（0–360）對應的名稱；H = 360 視同 0 */
export const hueName = (h: number) => HUES.find(([max]) => h % 360 < max)?.[1] ?? 'Pink'

const isWhite = (c: RGBA) => c.r >= 0.995 && c.g >= 0.995 && c.b >= 0.995
const isBlack = (c: RGBA) => c.r <= 0.005 && c.g <= 0.005 && c.b <= 0.005

const TEXT_NAMES = ['Primary', 'Secondary', 'Tertiary']
const BG_NAMES = ['Page', 'Surface', 'Subtle']
const BORDER_NAMES = ['Default', 'Strong']
const KIND_ORDER: UseKind[] = ['text', 'background', 'border']

type Category = 'Brand' | 'Text' | 'Background' | 'Border' | 'Shadow'
const CATEGORY_ORDER: Category[] = ['Brand', 'Text', 'Background', 'Border', 'Shadow']

function categoryOf(c: Cluster): Category {
  if (toOklch(c.rep).C >= BRAND_CHROMA) return 'Brand'
  let best: UseKind | null = null
  for (const k of KIND_ORDER) if (c.uses[k] > 0 && (best === null || c.uses[k] > c.uses[best])) best = k
  if (best === null) return 'Shadow'
  return best === 'text' ? 'Text' : best === 'background' ? 'Background' : 'Border'
}

function nameClusters(clusters: Cluster[]): Map<Cluster, string> {
  const names = new Map<Cluster, string>()
  const byCat = new Map<Category, Cluster[]>()
  for (const c of clusters) {
    const cat = categoryOf(c)
    byCat.set(cat, [...(byCat.get(cat) ?? []), c])
  }
  const pct = (c: Cluster) => (c.rep.a < OPAQUE_ALPHA ? ` ${Math.round(c.rep.a * 100)}%` : '')

  for (const [cat, list] of byCat) {
    if (cat === 'Brand') {
      const groups = new Map<string, Cluster[]>()
      for (const c of [...list].sort((a, b) => b.count - a.count)) {
        const h = hueName(toOklch(c.rep).H)
        groups.set(h, [...(groups.get(h) ?? []), c])
      }
      for (const [h, g] of groups) g.forEach((c, i) => names.set(c, `Brand/${h}${g.length > 1 ? `-${i + 1}` : ''}${pct(c)}`))
      continue
    }
    // 純白 / 純黑：不佔序號。Background / Text 的不透明白黑照一般序號走
    const plain = (c: Cluster) => (isWhite(c.rep) || isBlack(c.rep)) && (c.rep.a < OPAQUE_ALPHA || (cat !== 'Background' && cat !== 'Text'))
    const seq = list.filter(c => !plain(c))
    for (const c of list.filter(plain)) names.set(c, `${cat}/${isWhite(c.rep) ? 'White' : 'Black'}${pct(c)}`)
    // Background 依亮度由高到低，其餘依次數
    const sorted = cat === 'Background'
      ? [...seq].sort((a, b) => toOklch(b.rep).L - toOklch(a.rep).L || b.count - a.count)
      : [...seq].sort((a, b) => b.count - a.count)
    const preset = cat === 'Text' ? TEXT_NAMES : cat === 'Background' ? BG_NAMES : cat === 'Border' ? BORDER_NAMES : []
    sorted.forEach((c, i) => names.set(c, `${cat}/${preset[i] ?? i + 1}${pct(c)}`))
  }
  // 最後確保名稱不重複（例如 #000 與 #010101 沒合併時都叫 Border/Black）：次數多的保留原名，其餘加 " 2"、" 3"
  const used = new Set<string>()
  for (const c of [...clusters].sort((a, b) => b.count - a.count)) {
    const base = names.get(c)!
    let out = base
    for (let k = 2; used.has(out); k++) out = `${base} ${k}`
    used.add(out)
    names.set(c, out)
  }
  return names
}

/** 把相近顏色合併成 token，並把 token id 寫回 roots 內的 paint / run / effect */
export function assignColorTokens(roots: DrawFrame[]): { tokens: DrawColorToken[]; limitExceeded: boolean } {
  const uses = collect(roots)
  if (!uses.length) return { tokens: [], limitExceeded: false }

  let clusters: Cluster[] = []
  let limitExceeded = false
  for (let t = START_THRESHOLD; ; t += THRESHOLD_STEP) {
    const th = Math.min(t, MAX_THRESHOLD)
    clusters = cluster(uses, th)
    if (clusters.length <= MAX_TOKENS) break
    if (th >= MAX_THRESHOLD - 1e-9) { limitExceeded = true; break }
  }

  const names = nameClusters(clusters)
  const ordered = [...clusters].sort((a, b) => {
    const ca = CATEGORY_ORDER.indexOf(categoryOf(a)), cb = CATEGORY_ORDER.indexOf(categoryOf(b))
    return ca - cb || names.get(a)!.localeCompare(names.get(b)!, 'en', { numeric: true })
  })
  const tokens = ordered.map((c, i): DrawColorToken => {
    const id = `c${i + 1}`
    for (const u of c.members) u.apply(id)
    return { id, name: names.get(c)!, value: { ...c.rep }, uses: { ...c.uses } }
  })
  return { tokens, limitExceeded }
}

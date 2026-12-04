import type {
  CaptureDoc, DrawComponent, DrawComponentVariant, DrawFrame, DrawInstance, DrawLayout, DrawNode, DrawOverride, RawNode, ViewportKey,
} from '~~/layers/tools/shared/figma-capture/types'
import { detectCandidates, type CandidateGroup } from './detect'
import { pairingSignature } from './signature'
import { restyleNode } from '../toDraw'

type Images = { assets: CaptureDoc['images']; svgs: Record<string, string> }
export interface ComponentPage { viewport: ViewportKey; root: DrawFrame; raw: RawNode }
/** 巢狀 instance 的主元件（依 componentId + viewport 找） */
type MasterLookup = (componentId: string, viewport: ViewportKey) => DrawFrame | undefined

const SIZE_TOLERANCE = 2        // 尺寸、位置差 ≤ 2px 視為相同
const MIN_TEXT_OVERLAP = 0.5    // 桌機手機配對：文字內容至少一半重疊
const DEFAULT_MAX_SETS = 40
const MAX_TRANSITION_MS = 1000  // 原型轉場時長上限（spec 5.4）

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const near = (a: number, b: number): boolean => Math.abs(a - b) <= SIZE_TOLERANCE

// 整個 DrawLayout 都要相同（mode、gap、padding、對齊、換行）
const sameLayout = (a: DrawLayout | null, b: DrawLayout | null): boolean => (!a || !b ? a === b : same(a, b))

/**
 * 畫出來是否幾乎一樣（spec 5.2）：只有文字內容、文字 run、圖片 imageId 可以不同（實例只覆寫這些）。
 * 高度只有其中一邊是 FIXED 時才比（隨內容長高的 HUG 不比）。
 * 子節點另外要 opacity、sizing、absolute 相同；x / y 只在父層沒有 Auto Layout 或子節點是絕對定位時比。
 * 最外層的 opacity / sizing / 位置不比（實例自己帶）。巢狀 instance 只比 componentId 與尺寸，內部差異交給 diffOverrides。
 */
export function sameShape(a: DrawNode, b: DrawNode): boolean {
  if (a.kind !== b.kind) return false
  if (!near(a.width, b.width)) return false
  if ((a.sizingV === 'FIXED' || b.sizingV === 'FIXED') && !near(a.height, b.height)) return false
  switch (a.kind) {
    case 'text': return a.align === (b as typeof a).align
    case 'image': { const o = b as typeof a; return a.scaleMode === o.scaleMode && same(a.radii, o.radii) }
    case 'svg': return a.svg === (b as typeof a).svg
    case 'instance': return a.componentId === (b as typeof a).componentId
    case 'frame': {
      const o = b as typeof a
      if (!sameLayout(a.layout, o.layout) || a.children.length !== o.children.length || a.clip !== o.clip) return false
      if (!same(a.fills, o.fills) || !same(a.strokes, o.strokes) || !same(a.strokeWeights, o.strokeWeights)) return false
      if (!same(a.radii, o.radii) || !same(a.effects, o.effects)) return false
      return a.children.every((c, i) => {
        const d = o.children[i]!
        if (c.absolute !== d.absolute || c.opacity !== d.opacity || c.sizingH !== d.sizingH || c.sizingV !== d.sizingV) return false
        if ((a.layout === null || c.absolute) && !(near(c.x, d.x) && near(c.y, d.y))) return false
        return sameShape(c, d)
      })
    }
  }
}

/** 覆寫不出來（缺巢狀主元件可查預設值）時中止 */
class CannotOverride extends Error {}

const joinPath = (path: string, i: number | string): string => (path ? `${path}.${i}` : String(i))

/** 節點本身可覆寫的內容 */
function contentOf(n: DrawNode): DrawOverride | undefined {
  if (n.kind === 'text') return { characters: n.characters, runs: n.runs }
  if (n.kind === 'image') return { imageId: n.imageId }
  return undefined
}

/** 主元件裡 path 那個節點的內容（穿過巢狀 instance 時先看它的覆寫）。 */
function defaultAt(componentId: string, viewport: ViewportKey, path: string, lookup: MasterLookup | undefined): DrawOverride | undefined {
  const master = lookup?.(componentId, viewport)
  if (!master) throw new CannotOverride()
  const steps = path.split('.').map(Number)
  let node: DrawNode = master
  for (let i = 0; i < steps.length; i++) {
    if (node.kind === 'instance') {
      const rest = steps.slice(i).join('.')
      return node.overrides[rest] ?? defaultAt(node.componentId, node.variant.viewport, rest, lookup)
    }
    if (node.kind !== 'frame') return undefined
    const next: DrawNode | undefined = node.children[steps[i]!]
    if (!next) return undefined
    node = next
  }
  return contentOf(node)
}

function collectOverrides(m: DrawNode, o: DrawNode, path: string, out: Record<string, DrawOverride>, lookup: MasterLookup | undefined): void {
  if (m.kind === 'text' && o.kind === 'text') {
    if (m.characters !== o.characters || !same(m.runs, o.runs)) out[path] = { characters: o.characters, runs: o.runs }
  } else if (m.kind === 'image' && o.kind === 'image') {
    if (m.imageId !== o.imageId) out[path] = { imageId: o.imageId }
  } else if (m.kind === 'frame' && o.kind === 'frame') {
    m.children.forEach((c, i) => collectOverrides(c, o.children[i]!, joinPath(path, i), out, lookup))
  } else if (m.kind === 'instance' && o.kind === 'instance') {
    // 兩邊同一個主元件：沒覆寫的那邊顯示主元件預設值
    for (const key of new Set([...Object.keys(m.overrides), ...Object.keys(o.overrides)])) {
      const at = () => defaultAt(o.componentId, o.variant.viewport, key, lookup)
      const vm = m.overrides[key] ?? at()
      const vo = o.overrides[key] ?? at()
      if (vo && !same(vm, vo)) out[joinPath(path, key)] = vo
    }
  }
}

/**
 * 實例相對主元件的覆寫；key 是主元件內的 index path（穿進巢狀 instance 時接著用它主元件內的 index）。
 * 回傳 null = 外觀或結構不同，不能當實例。lookup 用來查巢狀主元件的預設值，沒有又需要時也回傳 null。
 */
export function diffOverrides(master: DrawFrame, occ: DrawFrame, lookup?: MasterLookup): Record<string, DrawOverride> | null {
  if (!sameShape(master, occ)) return null
  const out: Record<string, DrawOverride> = {}
  try {
    collectOverrides(master, occ, '', out, lookup)
  } catch (e) {
    if (e instanceof CannotOverride) return null
    throw e
  }
  return out
}

// ---- 頁面樹索引 ----

interface Loc { parent: DrawFrame; index: number; node: DrawNode }
type PageIndex = Map<number, Loc>

function indexTree(frame: DrawFrame, out: PageIndex = new Map()): PageIndex {
  frame.children.forEach((c, index) => {
    if (c.rawId >= 0) out.set(c.rawId, { parent: frame, index, node: c })
    if (c.kind === 'frame') indexTree(c, out)
  })
  return out
}

function forgetDescendants(n: DrawNode, index: PageIndex): void {
  if (n.kind !== 'frame') return
  for (const c of n.children) { index.delete(c.rawId); forgetDescendants(c, index) }
}

/** RawNode 在頁面樹裡畫成的節點；單純 wrapper 被壓平時改找唯一的子節點。 */
function locate(n: RawNode, index: PageIndex): Loc | undefined {
  for (let cur: RawNode | undefined = n; cur; cur = cur.children.length === 1 ? cur.children[0] : undefined) {
    const loc = index.get(cur.id)
    if (loc) return loc
  }
  return undefined
}

function toInstance(n: DrawNode, componentId: string, viewport: ViewportKey, overrides: Record<string, DrawOverride>): DrawInstance {
  return {
    kind: 'instance', name: n.name, x: n.x, y: n.y, width: n.width, height: n.height, opacity: n.opacity,
    absolute: n.absolute, sizingH: n.sizingH, sizingV: n.sizingV, rawId: n.rawId,
    ...(n.tag ? { tag: n.tag } : {}), ...(n.motion ? { motion: n.motion } : {}),
    componentId, variant: { viewport, state: 'Default' }, overrides,
  }
}

/** 主元件的根：複製畫出來的節點，放在原點；隨內容長高的保留 HUG，其餘 FIXED。 */
function masterRoot(f: DrawFrame): DrawFrame {
  const root = structuredClone(f)
  root.x = 0
  root.y = 0
  root.absolute = false
  root.sizingH = 'FIXED'
  root.sizingV = root.sizingV === 'HUG' && root.layout ? 'HUG' : 'FIXED'
  return root
}

// ---- Hover variant ----

function walkRaw(n: RawNode, out: RawNode[] = []): RawNode[] {
  out.push(n)
  n.children.forEach(c => walkRaw(c, out))
  return out
}

/** '0.3s' → 300、'200ms' → 200；逗號清單取最長，上限 1000；沒有或是 0 → undefined */
function transitionMsOf(n: RawNode): number | undefined {
  let max = 0
  for (const t of n.motion?.transitions ?? []) {
    for (const part of t.duration.split(',')) {
      const v = part.trim()
      const num = parseFloat(v)
      if (!Number.isFinite(num)) continue
      max = Math.max(max, v.endsWith('ms') ? num : num * 1000)
    }
  }
  return max > 0 ? Math.min(Math.round(max), MAX_TRANSITION_MS) : undefined
}

/**
 * State = Hover（spec 5.4）。不重畫整個子樹：convertSubtree 沒有頁面的裁切、視窗脈絡，
 * 畫出來的節點組合會跟 Default 不同，巢狀群組也會變回 frame。
 * 改成複製 Default 主元件，依 rawId 找到對應的 RawNode，只對有 hover 差異的節點蓋上 hover 樣式、重算外觀
 * （restyleNode）；結構、位置、巢狀 instance 都跟 Default 一樣。
 * hover 差異收集自 source 與子孫的 RawNode.hover（同一 path 深的蓋淺的）。巢狀 instance 不往裡走：
 * 裡面按鈕的 hover 屬於按鈕自己的元件。被壓平或沒畫出來的節點蓋不到。沒有任何改變 → null。
 */
function hoverVariant(master: DrawFrame, source: RawNode, images: Images): DrawComponentVariant | null {
  const nodes = walkRaw(source)
  const byPath = new Map<string, Record<string, string>>()
  for (const n of nodes) {
    for (const [path, diff] of Object.entries(n.hover ?? {})) byPath.set(path, { ...byPath.get(path), ...diff })
  }
  if (!byPath.size) return null
  const byId = new Map(nodes.map(n => [n.id, n]))

  const patch = (node: DrawNode): DrawNode => {
    if (node.kind === 'instance') return node
    const n = byId.get(node.rawId)
    const diff = n && byPath.get(n.path)
    let out: DrawNode = node
    if (n && diff) {
      // 文字 run 自己的樣式若是繼承來的（跟節點相同），也一起換成 hover 值
      const runs = n.text?.runs.map(r => {
        const style = { ...r.style }
        for (const [k, v] of Object.entries(diff)) if (k in style && style[k] === n.style[k]) style[k] = v
        return { ...r, style }
      })
      const hovered: RawNode = { ...n, style: { ...n.style, ...diff }, ...(n.text && runs ? { text: { ...n.text, runs } } : {}) }
      out = restyleNode(node, hovered, images)
    }
    return out.kind === 'frame' ? { ...out, children: out.children.map(patch) } : out
  }
  const root = patch(structuredClone(master)) as DrawFrame
  if (same(root, master)) return null
  const transitionMs = transitionMsOf(source)
  return { viewport: 'desktop', state: 'Hover', root, ...(transitionMs ? { transitionMs } : {}) }
}

// ---- 分組、配對、排序 ----

interface Member { page: number; group: CandidateGroup; score: number; depth: number }
interface ComponentSet { members: Member[]; score: number; name: string; interactiveOnly: boolean }

const groupScore = (g: CandidateGroup): number => g.nodes.length * g.nodes[0]!.rect.width * g.nodes[0]!.rect.height

function textSet(nodes: RawNode[]): Set<string> {
  const out = new Set<string>()
  const walk = (n: RawNode): void => {
    const t = n.text?.characters.replace(/\s+/g, '')
    if (t) out.add(t)
    n.children.forEach(walk)
  }
  nodes.forEach(walk)
  return out
}

function textOverlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0
  let common = 0
  for (const t of a) if (b.has(t)) common++
  return common / Math.max(a.size, b.size)
}

/** 桌機群和手機群配對：pairingSignature 相同、文字重疊 ≥ 50%，一對一，重疊最多的優先。 */
function pairSets(members: Member[], pages: ComponentPage[]): ComponentSet[] {
  const byScore = [...members].sort((a, b) => b.score - a.score)
  const desk = byScore.filter(m => pages[m.page]!.viewport === 'desktop')
  const mob = byScore.filter(m => pages[m.page]!.viewport === 'mobile')
  const sig = new Map(members.map(m => [m, pairingSignature(m.group.nodes[0]!)]))
  const texts = new Map(members.map(m => [m, textSet(m.group.nodes)]))
  const taken = new Set<Member>()
  const sets: ComponentSet[] = []
  for (const d of desk) {
    let best: Member | undefined
    let bestOverlap = MIN_TEXT_OVERLAP
    for (const m of mob) {
      if (taken.has(m) || sig.get(m) !== sig.get(d)) continue
      const o = textOverlap(texts.get(d)!, texts.get(m)!)
      if (o >= bestOverlap && (!best || o > bestOverlap)) { best = m; bestOverlap = o }
    }
    if (best) taken.add(best)
    sets.push(makeSet(best ? [d, best] : [d]))
  }
  for (const m of mob) if (!taken.has(m)) sets.push(makeSet([m]))
  return sets
}

const makeSet = (members: Member[]): ComponentSet => ({
  members,
  score: Math.max(...members.map(m => m.score)),
  name: members[0]!.group.name,
  interactiveOnly: members.some(m => m.group.interactiveOnly),
})

/**
 * 處理順序：被包含的元件組先做（巢狀實例才建得起來）；同時可做的，按鈕例外的群先、深的先、分數高的先。
 * 互相包含（極少見）時照同樣的優先序硬拆。
 */
function processOrder(sets: ComponentSet[], pages: ComponentPage[]): ComponentSet[] {
  const ancestors = pages.map((p) => {
    const map = new Map<RawNode, RawNode[]>()
    const walk = (n: RawNode, chain: RawNode[]): void => { map.set(n, chain); n.children.forEach(c => walk(c, [...chain, n])) }
    walk(p.raw, [])
    return map
  })
  const contains = (outer: ComponentSet, inner: ComponentSet): boolean => outer.members.some((om) => {
    const own = new Set(om.group.nodes)
    return inner.members.some(im => im.page === om.page && im.group.nodes.some(n => ancestors[im.page]!.get(n)?.some(a => own.has(a))))
  })
  const deps = new Map(sets.map(s => [s, sets.filter(o => o !== s && contains(s, o))]))
  const depth = (s: ComponentSet) => Math.max(...s.members.map(m => m.depth))
  const better = (a: ComponentSet, b: ComponentSet) =>
    Number(b.interactiveOnly) - Number(a.interactiveOnly) || depth(b) - depth(a) || b.score - a.score

  const done = new Set<ComponentSet>()
  const out: ComponentSet[] = []
  while (out.length < sets.length) {
    const left = sets.filter(s => !done.has(s))
    const ready = left.filter(s => deps.get(s)!.every(d => done.has(d)))
    const next = (ready.length ? ready : left).sort(better)[0]!
    done.add(next)
    out.push(next)
  }
  return out
}

function rawDepths(root: RawNode): Map<RawNode, number> {
  const out = new Map<RawNode, number>()
  const walk = (n: RawNode, d: number): void => { out.set(n, d); n.children.forEach(c => walk(c, d + 1)) }
  walk(root, 0)
  return out
}

function uniqueName(name: string, used: Set<string>): string {
  let out = name
  for (let k = 2; used.has(out); k++) out = `${name} ${k}`
  used.add(out)
  return out
}

/**
 * 重複結構轉成主元件與實例（spec 5.2、5.3）。直接改 pages[].root：符合的節點換成 DrawInstance。
 * components 依處理順序輸出：被別的元件包含的排前面，外掛照陣列順序建。元件 id 依序為 k1、k2…
 * 桌機主元件或其子孫有 hover 時，Default 後面多一個 State = Hover 的 variant（hoverVariant）；手機不加。
 */
export function buildComponents(
  pages: ComponentPage[], images: Images, opts: { maxSets?: number } = {},
): { components: DrawComponent[]; notInstanced: number } {
  const maxSets = opts.maxSets ?? DEFAULT_MAX_SETS
  const members: Member[] = []
  pages.forEach((p, page) => {
    const depths = rawDepths(p.raw)
    for (const group of detectCandidates(p.raw, { maxGroups: Number.POSITIVE_INFINITY })) {
      members.push({ page, group, score: groupScore(group), depth: Math.max(...group.nodes.map(n => depths.get(n) ?? 0)) })
    }
  })
  // 配對後才算上限，依分數取前 maxSets 組
  const sets = pairSets(members, pages)
    .map((s, i) => ({ s, i }))
    .sort((a, b) => b.s.score - a.s.score || a.i - b.i)
    .slice(0, maxSets)
    .map(x => x.s)

  const indexes = pages.map(p => indexTree(p.root))
  const masters = new Map<string, DrawFrame>()
  const lookup: MasterLookup = (id, vp) => masters.get(`${id}:${vp}`)
  const components: DrawComponent[] = []
  const usedNames = new Set<string>()
  let notInstanced = 0

  for (const set of processOrder(sets, pages)) {
    const id = `k${components.length + 1}`
    const variants: DrawComponent['variants'] = []
    for (const m of set.members) {
      const page = pages[m.page]!
      const index = indexes[m.page]!
      const locs: Loc[] = []
      let source: RawNode | undefined   // 主元件（locs[0]）的來源 RawNode
      for (const n of m.group.nodes) {
        const loc = locate(n, index)
        // 只有畫成 frame 的才能當主元件 / 實例
        if (loc && loc.node.kind === 'frame' && !locs.some(l => l.node === loc.node)) {
          locs.push(loc)
          source ??= n
        }
      }
      if (!locs.length) continue
      const master = masterRoot(locs[0]!.node as DrawFrame)
      const replaced: Loc[] = []
      let failed = 0
      for (const loc of locs) {
        const overrides = diffOverrides(master, loc.node as DrawFrame, lookup)
        if (!overrides) { failed++; continue }
        loc.parent.children[loc.index] = toInstance(loc.node, id, page.viewport, overrides)
        replaced.push(loc)
      }
      notInstanced += failed
      // 只換得了一個（又不是按鈕例外）→ 整群撤銷
      if (replaced.length < 2 && !m.group.interactiveOnly) {
        for (const loc of replaced) loc.parent.children[loc.index] = loc.node
        continue
      }
      for (const loc of replaced) {
        forgetDescendants(loc.node, index)   // 已收進實例，後面的群不能再動
        index.set(loc.node.rawId, { ...loc, node: loc.parent.children[loc.index]! })
      }
      masters.set(`${id}:${page.viewport}`, master)
      variants.push({ viewport: page.viewport, state: 'Default', root: master })
      const hover = page.viewport === 'desktop' ? hoverVariant(master, source!, images) : null
      if (hover) variants.push(hover)
    }
    if (variants.length) components.push({ id, name: uniqueName(set.name, usedNames), variants })
  }
  return { components, notInstanced }
}

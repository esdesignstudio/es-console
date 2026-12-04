import type { RawNode } from '~~/layers/tools/shared/figma-capture/types'
import { layerName } from '../naming'
import { hasBoxVisuals } from '../prune'
import { layoutSignature } from './signature'

export interface CandidateGroup { signature: string; nodes: RawNode[]; name: string; interactiveOnly: boolean }

const WIDTH_TOLERANCE = 0.3
const MIN_DESCENDANTS = 3

function countDescendants(n: RawNode): number {
  let c = 0
  for (const ch of n.children) c += 1 + countDescendants(ch)
  return c
}

const hasContent = (n: RawNode): boolean =>
  !!(n.text || n.image) || n.children.some(hasContent)

/** 單一節點是否夠格成為重複結構的一份子（不含出現次數）。 */
function qualifies(n: RawNode): boolean {
  if (countDescendants(n) < MIN_DESCENDANTS && !hasBoxVisuals(n)) return false
  return hasContent(n)
}

/** 依第一個節點的寬度分群：差 ≤ 30% 才算同群。 */
function clusterByWidth(nodes: RawNode[]): RawNode[][] {
  const clusters: RawNode[][] = []
  for (const n of nodes) {
    const home = clusters.find((c) => {
      const w0 = c[0]!.rect.width
      return Math.abs(n.rect.width - w0) <= w0 * WIDTH_TOLERANCE
    })
    if (home) home.push(n)
    else clusters.push([n])
  }
  return clusters
}

const FALLBACK_NAMES: Record<string, string> = { a: 'Button', button: 'Button', li: 'List Item', article: 'Card' }

function groupName(n: RawNode): string {
  const named = n.dataComponent?.trim() || n.dataName?.trim()
  if (named) return named
  const base = layerName(n)
  return base === n.tag ? (FALLBACK_NAMES[n.tag] ?? 'Component') : base
}

const area = (n: RawNode): number => n.rect.width * n.rect.height

/** 在 RawNode 樹上找出重複結構的候選群組（spec 5.1）。 */
export function detectCandidates(root: RawNode, opts: { maxGroups?: number } = {}): CandidateGroup[] {
  const maxGroups = opts.maxGroups ?? 40
  const order: RawNode[] = []        // 前序（由上往下）
  const walk = (n: RawNode): void => { order.push(n); n.children.forEach(walk) }
  walk(root)

  // 1. 夠格的節點依簽章分組，再依寬度分群
  const bySig = new Map<string, RawNode[]>()
  const sigOf = new Map<RawNode, string>()
  for (const n of order) {
    if (n === root) continue
    const sig = layoutSignature(n)
    sigOf.set(n, sig)
    if (!qualifies(n)) continue
    const list = bySig.get(sig)
    if (list) list.push(n)
    else bySig.set(sig, [n])
  }
  const clusterOf = new Map<RawNode, RawNode[]>()
  for (const nodes of bySig.values()) {
    for (const c of clusterByWidth(nodes)) {
      if (c.length >= 2) for (const n of c) clusterOf.set(n, c)
    }
  }

  // 2. 由上往下取最大的：祖先已在群裡的節點不再成群
  const chosen = new Map<RawNode[], RawNode[]>()   // cluster → 實際入群的節點
  const visit = (n: RawNode, covered: boolean): void => {
    let next = covered
    const cluster = clusterOf.get(n)
    if (!covered && cluster) {
      const list = chosen.get(cluster)
      if (list) list.push(n)
      else chosen.set(cluster, [n])
      next = true
    }
    for (const c of n.children) visit(c, next)
  }
  visit(root, false)

  const groups: CandidateGroup[] = []
  for (const nodes of chosen.values()) {
    // 被祖先吃掉後剩不到 2 個的不成群
    if (nodes.length < 2) continue
    groups.push({ signature: sigOf.get(nodes[0]!)!, nodes, name: groupName(nodes[0]!), interactiveOnly: false })
  }

  // 3. 按鈕例外：有 hover 資料且沒在一般群裡的節點，單獨也成群（同簽章合併），不受「取最大」限制
  const inGroup = new Set(groups.flatMap(g => g.nodes))
  const interactive = new Map<string, RawNode[]>()
  for (const n of order) {
    if (n === root || !n.hover || inGroup.has(n)) continue
    const sig = sigOf.get(n)!
    const list = interactive.get(sig)
    if (list) list.push(n)
    else interactive.set(sig, [n])
  }
  for (const [signature, nodes] of interactive) {
    groups.push({ signature, nodes, name: groupName(nodes[0]!), interactiveOnly: true })
  }

  // 4. 上限：出現次數 × 第一個節點面積
  const score = (g: CandidateGroup): number => g.nodes.length * area(g.nodes[0]!)
  const top = groups
    .map((g, i) => ({ g, i }))
    .sort((a, b) => score(b.g) - score(a.g) || a.i - b.i)
    .slice(0, maxGroups)
    .map(x => x.g)

  // 5. 撞名加 ' 2'、' 3'…
  const seen = new Map<string, number>()
  for (const g of top) {
    const k = (seen.get(g.name) ?? 0) + 1
    seen.set(g.name, k)
    if (k > 1) g.name = `${g.name} ${k}`
  }
  return top
}

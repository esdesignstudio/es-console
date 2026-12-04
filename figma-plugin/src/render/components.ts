// DrawDocV2.components → Components Page 上的元件組（Viewport × State variant、hover 原型互動），以及頁面上的實例與覆寫
import type { DrawComponent, DrawDocV2, DrawFrame, DrawInstance, DrawNode, DrawOverride, ViewportKey } from '../../../layers/tools/shared/figma-capture/types'
import { addImageTarget, type RenderContext } from './context'
import { hoverReaction, IMAGE_PLACEHOLDER, locateOverride, nextFreeOffset, splitPath, variantName } from './pure'
import { applyRuns, FALLBACK } from './text'
import { setFrameMode, type TokenRefs } from './tokens'

const ROW_GAP = 80        // 元件組之間
const TITLE_GAP = 16      // 標題與元件組之間
const VARIANT_GAP = 40    // 組內 variant 之間（combineAsVariants 不會重排，先排好再合併）
const TITLE_SIZE = 24

export type BuildFn = (n: DrawNode, parent: FrameNode | PageNode, viewport: ViewportKey) => Promise<SceneNode>

export const componentKey = (componentId: string, viewport: ViewportKey, state: 'Default' | 'Hover') =>
  `${componentId}|${viewport}|${state}`

/** 元件組畫完的統計（匯入摘要用） */
export interface ComponentsSummary { sets: number; hover: number }

/**
 * 在匯入頁面後面建 Components Page，照 doc.components 的順序（被包含的先建）把每組畫出來。
 * into：建好一個就放進去，後面的元件組裡的巢狀實例才找得到主元件；回傳的就是這個 Map。
 * key = `${componentId}|${viewport}|${state}`
 */
export async function buildComponentsPage(
  doc: DrawDocV2,
  build: BuildFn,
  refs: TokenRefs | null,
  into = new Map<string, ComponentNode>(),
  importPage: PageNode = figma.currentPage,
  summary: ComponentsSummary = { sets: 0, hover: 0 },
): Promise<Map<string, ComponentNode>> {
  const list = doc.components ?? []
  if (!list.length) return into

  // 檔案裡已經有叫 Components 的頁面就沿用，新元件接在原本內容下面；沒有才新建（放在匯入頁面後面）
  let page = figma.root.children.find(p => p.name === 'Components')
  if (page) {
    await page.loadAsync()
  } else {
    page = figma.createPage()
    page.name = 'Components'
    const at = figma.root.children.indexOf(importPage)
    if (at >= 0) figma.root.insertChild(at + 1, page)
  }

  let y = nextFreeOffset(page.children.map(c => ({ start: c.y, size: c.height })), ROW_GAP)
  for (const c of list) {
    const row = await buildComponent(c, page, build, refs, into)
    if (!row) continue
    summary.sets++
    if (row.hasHover) summary.hover++

    const title = figma.createText()
    title.fontName = FALLBACK
    title.characters = c.name
    title.fontSize = TITLE_SIZE
    title.name = `${c.name}（標題）`
    page.appendChild(title)
    title.x = 0
    title.y = y
    row.node.x = 0
    row.node.y = y + title.height + TITLE_GAP
    y = row.node.y + row.node.height + ROW_GAP
  }
  return into
}

async function buildComponent(
  c: DrawComponent, page: PageNode, build: BuildFn, refs: TokenRefs | null, into: Map<string, ComponentNode>,
): Promise<{ node: ComponentNode | ComponentSetNode; hasHover: boolean } | null> {
  const nodes: ComponentNode[] = []
  let x = 0
  for (const v of c.variants) {
    const frame = await build(v.root, page, v.viewport)
    if (frame.type !== 'FRAME') { frame.remove(); continue }
    const comp = figma.createComponentFromNode(frame)
    comp.name = variantName(v)
    // spec 5.3：explicit mode 設在 variant 上，手機 variant 在元件頁才會用手機字級
    setFrameMode(comp, v.viewport, refs)
    comp.x = x
    comp.y = 0
    x += comp.width + VARIANT_GAP
    nodes.push(comp)
    into.set(componentKey(c.id, v.viewport, v.state), comp)
  }
  if (!nodes.length) return null

  // 只有一個 variant 時不成組，元件直接用元件名稱
  const node = nodes.length >= 2 ? figma.combineAsVariants(nodes, page) : nodes[0]!
  node.name = c.name

  // Hover 只在桌機（spec 5.4）；Hover 一定跟同視窗的 Default 在同一組
  const hover = c.variants.find(v => v.state === 'Hover')
  const hoverNode = hover && into.get(componentKey(c.id, hover.viewport, 'Hover'))
  const defaultNode = hover && into.get(componentKey(c.id, hover.viewport, 'Default'))
  const hasHover = !!(hoverNode && defaultNode)
  if (hasHover) await defaultNode.setReactionsAsync([hoverReaction(hoverNode.id, hover!.transitionMs)])
  return { node, hasHover }
}

/** 找不到主元件（例如那組被略過）→ null，由呼叫端畫成 placeholder */
export function createInstanceNode(n: DrawInstance, components: Map<string, ComponentNode>): InstanceNode | null {
  const main = components.get(componentKey(n.componentId, n.variant.viewport, 'Default'))
  if (!main) return null
  const inst = main.createInstance()
  inst.opacity = n.opacity
  inst.resize(Math.max(n.width, 0.01), Math.max(n.height, 0.01))
  return inst
}

/** 主元件的 DrawFrame（走覆寫路徑時要知道每一層是什麼節點） */
export type MasterRoot = (componentId: string, viewport: ViewportKey) => DrawFrame | undefined

/**
 * 照 overrides 的 index path 走 instance.children（locateOverride）；路徑經過巢狀實例時接著用它主元件裡的 index。
 * 文字：改 characters 再照 run 設樣式與顏色；圖片：換回 placeholder 並登記，圖片階段補上新圖。
 * 每個覆寫各自 try/catch：一個失敗不影響其他覆寫與整個匯入，回傳失敗的個數（匯入摘要用）。
 */
export async function applyOverrides(inst: InstanceNode, n: DrawInstance, master: MasterRoot, ctx: RenderContext): Promise<number> {
  let failed = 0
  const root = master(n.componentId, n.variant.viewport)
  for (const [path, o] of Object.entries(n.overrides)) {
    try {
      const hit = locateOverride<SceneNode>(inst, root, splitPath(path), master)
      if (hit) await applyOverride(hit.node, hit.draw, o, ctx)
    } catch {
      failed++
    }
  }
  return failed
}

async function applyOverride(node: SceneNode, draw: DrawNode, o: DrawOverride, ctx: RenderContext): Promise<void> {
  if (node.type === 'TEXT' && (o.characters !== undefined || o.runs)) {
    // 改 characters 前，節點現有的字型都要載入（都在 prepare 載過，這裡只是保險，已載入的不會重載）
    const len = node.characters.length
    const current = len ? node.getRangeAllFontNames(0, len) : [node.fontName as FontName]
    await Promise.all(current.map(f => figma.loadFontAsync(f).catch(() => undefined)))
    if (o.characters !== undefined) node.characters = o.characters
    if (o.runs) await applyRuns(node, o.runs, ctx.fonts, ctx.tokens, ctx.viewport)
    return
  }
  if (o.imageId && draw.kind === 'image' && (node.type === 'RECTANGLE' || node.type === 'FRAME')) {
    node.fills = [IMAGE_PLACEHOLDER]
    addImageTarget(ctx, o.imageId, { node, index: 0, scaleMode: draw.scaleMode })
  }
}

// DrawDoc → 新 Figma page。流程：字型 → 變數與文字樣式（v2）→ Components Page 與元件組（v2.1）→ 節點（深度優先）→ need-images → 補圖 → result
import type { DrawDoc, DrawDocV2, DrawFrame, DrawInstance, DrawNode, ViewportKey } from '../../../layers/tools/shared/figma-capture/types'
import type { ImportTarget, MainToUi, RenderResult } from '../messages'
import { applyOverrides, buildComponentsPage, componentKey, createInstanceNode, type ComponentsSummary } from './components'
import { FAILED_SUFFIX, type RenderContext } from './context'
import { createFrameNode } from './frame'
import { createImageNode, placeholderRect } from './image'
import { effectiveSizing, ImageWait, nextFreeOffset, pageName } from './pure'
import { createSvgNode } from './svg'
import { createTextNode, FontCache } from './text'
import { createTokens, setFrameMode, styleFont } from './tokens'

const YIELD_EVERY = 200
const MOBILE_X = 1440 + 200   // Desktop 在 (0,0)，Mobile 在右邊隔 200
const PAGE_GAP = 400          // 匯入到既有頁面時，跟原本內容的距離
const IMAGES_TIMEOUT_MS = 5 * 60 * 1000   // 圖片階段總時限：到時還沒回來的一律算失敗，render 一定會結束

type Post = (m: MainToUi) => void

function countNodes(n: DrawNode): number {
  return n.kind === 'frame' ? 1 + n.children.reduce((s, c) => s + countNodes(c), 0) : 1
}

const tick = () => new Promise<void>(r => setTimeout(r, 0))

export class Renderer {
  private ctx: RenderContext = { fonts: new FontCache(), images: new Map(), failedSvgs: 0, tokens: null, viewport: 'desktop' }
  private created = 0
  private total = 0
  private wait: ImageWait | null = null
  private failedImages = new Set<string>()
  private finish: (() => void) | null = null
  private components = new Map<string, ComponentNode>()          // `${componentId}|${viewport}|${state}` → 主元件
  private masters = new Map<string, DrawFrame>()                 // 同一個 key → 主元件的 DrawFrame（走覆寫路徑用）
  private summary: ComponentsSummary = { sets: 0, hover: 0 }
  private onPage = false        // 正在畫匯入頁（實例只算頁面上的）
  private instances = 0
  private missingComponents = 0
  private failedOverrides = 0

  constructor(readonly captureId: string, private post: Post) {}

  async render(doc: DrawDoc | DrawDocV2, target: ImportTarget = 'new'): Promise<RenderResult> {
    const v2 = 'version' in doc && doc.version === 2 ? doc : null
    const tokens = v2?.tokens
    const components = v2?.components ?? []
    let page: PageNode
    if (target === 'current') {
      page = figma.currentPage
    } else {
      page = figma.createPage()
      const captured = new Date(doc.capturedAt)
      page.name = pageName(doc.url, Number.isNaN(captured.getTime()) ? new Date() : captured)
      await figma.setCurrentPageAsync(page)
    }
    // 放進既有頁面時，新的 Frame 排在現有內容右邊隔 PAGE_GAP，不蓋到原本的東西
    const originX = nextFreeOffset(page.children.map(c => ({ start: c.x, size: c.width })), PAGE_GAP)

    const roots = doc.pages.map(p => p.root)
    const variantRoots = components.flatMap(c => c.variants.map(v => v.root))
    const styleFonts = (tokens?.textStyles ?? []).map(s => ({ run: styleFont(s), sample: s.sample }))
    await this.ctx.fonts.prepare([...roots, ...variantRoots], (done, total) => this.post({ type: 'progress', phase: 'fonts', done, total }), styleFonts)

    let stylesFailed = false
    if (tokens) {
      this.post({ type: 'progress', phase: 'styles', done: 0, total: 1 })
      try {
        this.ctx.tokens = await createTokens(tokens, this.ctx.fonts, new Date())
      } catch (e) {
        // createTokens 失敗時已自己刪掉這次建的集合與文字樣式；這裡改成不套用樣式，照樣畫完
        console.error('[es-html-to-figma] 整理樣式失敗', e)
        this.ctx.tokens = null
        stylesFailed = true
      }
    }

    this.total = [...roots, ...variantRoots].reduce((s, r) => s + countNodes(r), 0)

    if (v2 && components.length) {
      this.post({ type: 'progress', phase: 'components', done: 0, total: 1 })
      for (const c of components) for (const v of c.variants) this.masters.set(componentKey(c.id, v.viewport, v.state), v.root)
      await buildComponentsPage(v2, (n, parent, viewport) => {
        this.ctx.viewport = viewport
        return this.build(n, parent, false)
      }, this.ctx.tokens, this.components, page, this.summary)
    }

    this.onPage = true
    const frames: FrameNode[] = []
    for (const p of doc.pages) {
      this.ctx.viewport = p.viewport
      const f = (await this.build(p.root, page, false)) as FrameNode
      setFrameMode(f, p.viewport, this.ctx.tokens)
      f.x = originX + (p.viewport === 'desktop' ? 0 : MOBILE_X)
      f.y = 0
      frames.push(f)
    }
    this.post({ type: 'progress', phase: 'nodes', done: this.created, total: this.total })

    await this.loadImages(doc)

    this.post({ type: 'progress', phase: 'done', done: 1, total: 1 })
    if (frames.length) figma.viewport.scrollAndZoomIntoView(frames)
    return {
      pageId: page.id,
      nodeCount: this.created,
      missingFonts: [...this.ctx.fonts.missing.values()],
      failedImages: this.failedImages.size + this.ctx.failedSvgs,
      colorVariables: this.ctx.tokens?.colors.size ?? 0,
      textStyles: this.ctx.tokens?.textStyles.size ?? 0,
      colorLimitExceeded: !stylesFailed && (tokens?.colorLimitExceeded ?? false),
      stylesFailed,
      modeFallback: !!this.ctx.tokens && !this.ctx.tokens.typography && this.ctx.tokens.textStyles.size > 0,
      components: this.summary.sets,
      instances: this.instances,
      hoverComponents: this.summary.hover,
      missingComponents: this.missingComponents,
      notInstanced: v2?.notes?.notInstanced ?? 0,
      failedOverrides: this.failedOverrides,
    }
  }

  /** UI 每下載完（或放棄）一張圖就呼叫一次；逾時後才到的、或重複的會被忽略。 */
  onImage(imageId: string, bytes: Uint8Array | null): void {
    const wait = this.wait
    if (!wait || !wait.settle(imageId)) return
    let hash: string | null = null
    if (bytes) {
      try {
        hash = figma.createImage(bytes).hash
      } catch {
        hash = null
      }
    }
    if (hash) this.applyImage(imageId, hash)
    else this.markFailed(imageId)
    this.post({ type: 'progress', phase: 'images', done: wait.done, total: wait.total })
    if (wait.finished) this.finish?.()
  }

  private async loadImages(doc: DrawDoc): Promise<void> {
    const wait = new ImageWait(this.ctx.images.keys(), id => doc.images[id]?.ok === false)
    wait.preFailed.forEach(id => this.markFailed(id))
    if (wait.finished) return
    this.wait = wait
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = new Promise<void>((resolve) => {
      this.finish = resolve
      timer = setTimeout(() => {
        wait.expire().forEach(id => this.markFailed(id))
        resolve()
      }, IMAGES_TIMEOUT_MS)
    })
    this.post({ type: 'progress', phase: 'images', done: wait.done, total: wait.total })
    this.post({ type: 'need-images', captureId: this.captureId, imageIds: wait.requested })
    try {
      await done
    } finally {
      clearTimeout(timer)
      this.finish = null
    }
  }

  private applyImage(imageId: string, imageHash: string): void {
    for (const t of this.ctx.images.get(imageId) ?? []) {
      const fills = [...(t.node.fills as readonly Paint[])]
      fills[t.index] = { type: 'IMAGE', imageHash, scaleMode: t.scaleMode }
      t.node.fills = fills
    }
  }

  private markFailed(imageId: string): void {
    this.failedImages.add(imageId)
    for (const t of this.ctx.images.get(imageId) ?? []) {
      if (!t.node.name.endsWith(FAILED_SUFFIX)) t.node.name += FAILED_SUFFIX
    }
  }

  private async createNode(n: DrawNode): Promise<SceneNode> {
    switch (n.kind) {
      case 'frame': return createFrameNode(n, this.ctx)
      case 'text': return createTextNode(n, this.ctx)
      case 'image': return createImageNode(n, this.ctx)
      case 'svg': return createSvgNode(n, this.ctx)
      case 'instance': return this.createInstance(n)
    }
  }

  /** 實例：找不到主元件時畫成灰色方塊，名稱標「元件遺失」並計入摘要 */
  private async createInstance(n: DrawInstance): Promise<SceneNode> {
    const inst = createInstanceNode(n, this.components)
    if (!inst) {
      this.missingComponents++
      return placeholderRect(n, `${n.name}（元件遺失）`)
    }
    this.failedOverrides += await applyOverrides(inst, n, (id: string, vp: ViewportKey) => this.masters.get(componentKey(id, vp, 'Default')), this.ctx)
    if (this.onPage) this.instances++
    return inst
  }

  private async build(n: DrawNode, parent: FrameNode | PageNode, parentHasLayout: boolean): Promise<SceneNode> {
    const node = await this.createNode(n)
    parent.appendChild(node)

    // append 之後才能設 ABSOLUTE / 座標 / sizing
    if (parent.type === 'FRAME') {
      const absolute = parentHasLayout && n.absolute
      if (absolute && 'layoutPositioning' in node) node.layoutPositioning = 'ABSOLUTE'
      if (!parentHasLayout || absolute) {
        node.x = n.x
        node.y = n.y
      }
      this.applySizing(node, n, parentHasLayout)
    }

    if (++this.created % YIELD_EVERY === 0) {
      this.post({ type: 'progress', phase: 'nodes', done: this.created, total: this.total })
      await tick()
    }

    if (n.kind === 'frame') {
      for (const c of n.children) await this.build(c, node as FrameNode, n.layout !== null)
    }
    return node
  }

  /**
   * FIXED 是建立時的預設，不必設；只設 FILL / HUG（effectiveSizing 已處理 Figma 的限制）。
   * 文字一律 textAutoResize = HEIGHT（＝寬 FIXED、高 HUG），只可能再改成寬 FILL。
   */
  private applySizing(node: SceneNode, n: DrawNode, parentHasLayout: boolean): void {
    if (!('layoutSizingHorizontal' in node)) return
    const absolute = parentHasLayout && n.absolute
    // 實例看主元件有沒有 Auto Layout
    const canHug = n.kind === 'frame' ? (n as DrawFrame).layout !== null : n.kind === 'instance' && node.type === 'INSTANCE' && node.layoutMode !== 'NONE'
    const h = effectiveSizing(n.sizingH, { parentHasLayout, absolute, canHug })
    const v = effectiveSizing(n.sizingV, { parentHasLayout, absolute, canHug })
    if (h !== 'FIXED') node.layoutSizingHorizontal = h
    if (n.kind !== 'text' && v !== 'FIXED') node.layoutSizingVertical = v
  }
}

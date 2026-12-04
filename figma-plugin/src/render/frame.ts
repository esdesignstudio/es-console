// DrawFrame → FrameNode（只設自身樣式與 Auto Layout；子節點由 index.ts 遞迴 append）
import type { DrawFrame } from '../../../layers/tools/shared/figma-capture/types'
import { addImageTarget, type RenderContext } from './context'
import { toFigmaEffect, toFigmaPaint } from './pure'
import { bindEffect, bindPaint } from './tokens'

export function createFrameNode(n: DrawFrame, ctx: RenderContext): FrameNode {
  const f = figma.createFrame()
  const w = Math.max(n.width, 0.01)
  const h = Math.max(n.height, 0.01)
  f.name = n.name || 'frame'

  f.fills = n.fills.map((p, index) => {
    if (p.type === 'IMAGE') addImageTarget(ctx, p.imageId, { node: f, index, scaleMode: p.scaleMode })
    return bindPaint(toFigmaPaint(p, w, h), p.type === 'SOLID' ? p.colorToken : undefined, ctx.tokens)
  })
  f.strokes = n.strokes.map(p => bindPaint(toFigmaPaint(p, w, h), p.type === 'SOLID' ? p.colorToken : undefined, ctx.tokens))
  if (n.strokes.length) {
    const [t, r, b, l] = n.strokeWeights
    f.strokeAlign = 'INSIDE'   // CSS border 在 box 內
    f.strokeTopWeight = t
    f.strokeRightWeight = r
    f.strokeBottomWeight = b
    f.strokeLeftWeight = l
  }
  const [tl, tr, br, bl] = n.radii
  f.topLeftRadius = tl
  f.topRightRadius = tr
  f.bottomRightRadius = br
  f.bottomLeftRadius = bl
  f.effects = n.effects.map(e => bindEffect(toFigmaEffect(e), e.colorToken, ctx.tokens))
  f.clipsContent = n.clip
  f.opacity = n.opacity

  // Auto Layout 必須在 append 子節點之前設好
  const L = n.layout
  if (L) {
    f.layoutMode = L.mode
    f.primaryAxisSizingMode = 'FIXED'
    f.counterAxisSizingMode = 'FIXED'
    f.itemSpacing = L.gap
    const [pt, pr, pb, pl] = L.padding
    f.paddingTop = pt
    f.paddingRight = pr
    f.paddingBottom = pb
    f.paddingLeft = pl
    f.primaryAxisAlignItems = L.primaryAlign
    f.counterAxisAlignItems = L.counterAlign
    if (L.mode === 'HORIZONTAL' && L.wrap) {
      f.layoutWrap = 'WRAP'
      f.counterAxisSpacing = L.counterGap
    }
  }
  f.resize(w, h)
  return f
}

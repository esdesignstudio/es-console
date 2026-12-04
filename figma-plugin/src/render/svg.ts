// DrawSvg → createNodeFromSvg；解析失敗 → 灰色 placeholder 並計入失敗
import type { DrawSvg } from '../../../layers/tools/shared/figma-capture/types'
import type { RenderContext } from './context'
import { placeholderRect } from './image'

export function createSvgNode(n: DrawSvg, ctx: RenderContext): SceneNode {
  let f: FrameNode
  try {
    f = figma.createNodeFromSvg(n.svg)
  } catch {
    ctx.failedSvgs++
    return placeholderRect(n, `${n.name || 'svg'}（SVG 失敗）`)
  }
  f.name = n.name || 'svg'
  f.opacity = n.opacity
  // SVG 本身的尺寸（viewBox / width 屬性）常與 CSS 顯示尺寸不同 → 先等比縮放向量，再補成精確框
  if (f.width > 0 && f.height > 0) {
    const k = Math.min(n.width / f.width, n.height / f.height)
    if (Number.isFinite(k) && k > 0 && Math.abs(k - 1) > 1e-3) f.rescale(k)
  }
  f.resize(Math.max(n.width, 0.01), Math.max(n.height, 0.01))
  return f
}

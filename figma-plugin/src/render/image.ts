// DrawImage → RectangleNode：先放灰色 placeholder，圖片 bytes 回來後由 index.ts 換成 IMAGE paint
import type { DrawImage } from '../../../layers/tools/shared/figma-capture/types'
import { addImageTarget, type RenderContext } from './context'
import { IMAGE_PLACEHOLDER } from './pure'

export function placeholderRect(n: Pick<DrawImage, 'name' | 'width' | 'height' | 'opacity'>, name = n.name): RectangleNode {
  const r = figma.createRectangle()
  r.name = name || 'image'
  r.fills = [IMAGE_PLACEHOLDER]
  r.opacity = n.opacity
  r.resize(Math.max(n.width, 0.01), Math.max(n.height, 0.01))
  return r
}

export function createImageNode(n: DrawImage, ctx: RenderContext): RectangleNode {
  const r = placeholderRect(n)
  const [tl, tr, br, bl] = n.radii
  r.topLeftRadius = tl
  r.topRightRadius = tr
  r.bottomRightRadius = br
  r.bottomLeftRadius = bl
  addImageTarget(ctx, n.imageId, { node: r, index: 0, scaleMode: n.scaleMode })
  return r
}

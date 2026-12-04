// 一次繪製共用的狀態：字型快取、待補圖片、失敗計數、顏色變數與文字樣式
import type { DrawPaint, ViewportKey } from '../../../layers/tools/shared/figma-capture/types'
import type { FontCache } from './text'
import type { TokenRefs } from './tokens'

export interface ImageTarget {
  node: FrameNode | RectangleNode
  index: number                       // node.fills 內要換掉的位置
  scaleMode: Extract<DrawPaint, { type: 'IMAGE' }>['scaleMode']
}

export interface RenderContext {
  fonts: FontCache
  images: Map<string, ImageTarget[]>  // imageId → 用到它的 placeholder
  failedSvgs: number
  tokens: TokenRefs | null            // null = 沒有整理樣式（v1 DrawDoc 或使用者關掉）
  viewport: ViewportKey               // 正在畫哪一頁（fallback 模式挑桌機 / 手機文字樣式用）
}

export function addImageTarget(ctx: RenderContext, imageId: string, t: ImageTarget): void {
  const list = ctx.images.get(imageId)
  if (list) list.push(t)
  else ctx.images.set(imageId, [t])
}

export const FAILED_SUFFIX = '（圖片失敗）'

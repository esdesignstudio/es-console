import type { CaptureDoc, DrawComponent, DrawDocV2, DrawFrame, ViewportKey } from '../../../shared/figma-capture/types'
import { toDrawDoc } from './toDraw'
import { buildComponents } from './components/build'
import { assignColorTokens } from './tokens/colors'
import { assignTextStyles } from './tokens/typography'

/**
 * DrawDoc v2：先轉成 v1，再依功能開關加上元件、顏色與文字樣式。
 * 元件要先於樣式：Hover variant 的顏色才會一起進顏色變數。
 * 樣式的走訪要涵蓋所有主元件 variant 的 root（依 variant 的 viewport 分群），
 * 實例覆寫裡的 run 由 tokens 的走訪從實例節點進去處理。
 */
export function toDrawDocV2(
  doc: CaptureDoc,
  opts: { svgImages?: Record<string, string>; styles: boolean; components: boolean },
): DrawDocV2 {
  const out: DrawDocV2 = { ...toDrawDoc(doc, { svgImages: opts.svgImages }), version: 2 }
  let components: DrawComponent[] = []
  if (opts.components) {
    const images = { assets: doc.images, svgs: opts.svgImages ?? {} }
    const pages = out.pages.map(p => ({ viewport: p.viewport, root: p.root, raw: doc.viewports[p.viewport]!.root }))
    const built = buildComponents(pages, images)
    components = built.components
    out.components = components
    out.notes = { notInstanced: built.notInstanced }
  }
  if (opts.styles) {
    const variantRoots: { viewport: ViewportKey; root: DrawFrame }[] = components.flatMap(c => c.variants.map(v => ({ viewport: v.viewport, root: v.root })))
    const { tokens: colors, limitExceeded } = assignColorTokens([...out.pages.map(p => p.root), ...variantRoots.map(v => v.root)])
    const { typography, textStyles } = assignTextStyles([...out.pages, ...variantRoots])
    out.tokens = { colors, typography, textStyles, colorLimitExceeded: limitExceeded }
  }
  return out
}

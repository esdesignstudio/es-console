import { readFile, stat } from 'node:fs/promises'
import FigmaCapture from '../../../../models/FigmaCapture'
import { verifyPluginToken } from '../../../../utils/figmaCapture/pluginToken'
import { imagePath, isMissingFile, readCaptureDoc } from '../../../../utils/figmaCapture/storage'
import { toDrawDoc } from '../../../../utils/figmaCapture/toDraw'
import { toDrawDocV2 } from '../../../../utils/figmaCapture/toDrawV2'
import { compareVersions } from '../../../../utils/figmaCapture/pluginVersion'
import { flattenSvgForFigma } from '../../../../utils/figmaCapture/svgFlatten'

const ID_RE = /^[0-9a-f]{24}$/i
const SVG_MAX_BYTES = 2 * 1024 * 1024

/** SVG 圖檔的原始碼（Figma 的圖片不支援 SVG，要改畫成向量）；讀不到或太大的就照舊當圖片。 */
async function readSvgImages(id: string, images: Record<string, { contentType: string; ok: boolean }>): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const [imageId, a] of Object.entries(images)) {
    if (!a.ok || !/^image\/svg\+xml\b/i.test(a.contentType)) continue
    try {
      const p = imagePath(id, imageId)
      if ((await stat(p)).size > SVG_MAX_BYTES) continue
      out[imageId] = flattenSvgForFigma(await readFile(p, 'utf8'))
    } catch { /* 檔案不見就略過 */ }
  }
  return out
}

/** 依外掛版本決定 draw API 的功能：沒帶版本或 < 2.0.0 → 全關（v1）；樣式 ≥ 2.0.0、元件 ≥ 2.1.0，可用 ?styles=0 / ?components=0 關掉。 */
export function drawFeatures(q: { pluginVersion?: string; styles?: string; components?: string }): { v2: boolean; styles: boolean; components: boolean } {
  const ver = typeof q.pluginVersion === 'string' ? q.pluginVersion : ''
  const v2 = !!ver && compareVersions(ver, '2.0.0') >= 0
  if (!v2) return { v2: false, styles: false, components: false }
  return { v2: true, styles: q.styles !== '0', components: compareVersions(ver, '2.1.0') >= 0 && q.components !== '0' }
}

/** GET /api/figma-plugin/captures/:id/draw — 外掛繪製用的 DrawDoc（只給已完成的擷取）。 */
export default defineEventHandler(async (event) => {
  await verifyPluginToken(event)

  const id = getRouterParam(event, 'id') || ''
  if (!ID_RE.test(id)) throw createError({ statusCode: 400, statusMessage: 'ID 格式不正確' })

  const capture: any = await FigmaCapture.findById(id).select('status').lean()
  if (!capture) throw createError({ statusCode: 404, statusMessage: '找不到這筆擷取紀錄' })
  if (capture.status !== 'done') throw createError({ statusCode: 409, statusMessage: '擷取尚未完成' })

  let doc
  try {
    doc = await readCaptureDoc(id)
  } catch (e) {
    if (isMissingFile(e)) throw createError({ statusCode: 404, statusMessage: '找不到擷取資料' })
    console.error(`[figma-plugin] 讀取擷取資料失敗 ${id}:`, (e as Error)?.message || e)
    throw createError({ statusCode: 500, statusMessage: '讀取擷取資料失敗' })
  }
  const svgImages = await readSvgImages(id, doc.images)
  try {
    const f = drawFeatures(getQuery(event) as Record<string, string | undefined>)
    if (!f.v2) return toDrawDoc(doc, { svgImages })
    try {
      return toDrawDocV2(doc, { svgImages, styles: f.styles, components: f.components })
    } catch (e) {
      // 樣式或元件整理出錯時不要整筆失敗：記 log 後改回不帶樣式與元件的 v2，外掛照樣能畫
      console.error(`[figma-plugin] 整理樣式 / 元件失敗，改成不帶樣式與元件 ${id}:`, (e as Error)?.message || e)
      return toDrawDocV2(doc, { svgImages, styles: false, components: false })
    }
  } catch (e) {
    console.error(`[figma-plugin] 轉換擷取資料失敗 ${id}:`, (e as Error)?.message || e)
    throw createError({ statusCode: 500, statusMessage: '讀取擷取資料失敗' })
  }
})

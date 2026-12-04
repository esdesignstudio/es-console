import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import FigmaCapture from '../../../../../models/FigmaCapture'
import { verifyPluginToken } from '../../../../../utils/figmaCapture/pluginToken'
import { imagePath, isMissingFile } from '../../../../../utils/figmaCapture/storage'
import { getCaptureImages } from '../../../../../utils/figmaCapture/captureImages'

const ID_RE = /^[0-9a-f]{24}$/i
const IMAGE_ID_RE = /^[a-f0-9]{16}$/

/**
 * GET /api/figma-plugin/captures/:id/images/:imageId — 外掛逐張下載擷取到的圖片。
 * 防路徑穿越：imageId 只收 16 碼小寫 hex，而且必須是該擷取 `images` 內 ok 的 key。
 */
export default defineEventHandler(async (event) => {
  await verifyPluginToken(event)

  const id = getRouterParam(event, 'id') || ''
  const imageId = getRouterParam(event, 'imageId') || ''
  if (!ID_RE.test(id) || !IMAGE_ID_RE.test(imageId)) {
    throw createError({ statusCode: 400, statusMessage: '參數格式不正確' })
  }

  const notFound = () => createError({ statusCode: 404, statusMessage: '找不到圖片' })
  // 只有「不存在」回 404；其他讀檔錯誤記 log 回 500
  const fileError = (e: unknown) => {
    if (isMissingFile(e)) return notFound()
    console.error(`[figma-plugin] 讀取圖片失敗 ${id}/${imageId}:`, (e as Error)?.message || e)
    return createError({ statusCode: 500, statusMessage: '讀取圖片失敗' })
  }
  const capture: any = await FigmaCapture.findById(id).select('status').lean()
  if (!capture || capture.status !== 'done') throw notFound()

  let images
  try {
    images = await getCaptureImages(id)
  } catch (e) {
    throw fileError(e)
  }
  const asset = Object.hasOwn(images, imageId) ? images[imageId] : undefined
  if (!asset || !asset.ok) throw notFound()

  const file = imagePath(id, imageId)
  try {
    await stat(file)
  } catch (e) {
    throw fileError(e)
  }

  setHeader(event, 'Content-Type', asset.contentType || 'application/octet-stream')
  setHeader(event, 'Cache-Control', 'private, max-age=86400')
  setHeader(event, 'X-Content-Type-Options', 'nosniff')
  return sendStream(event, createReadStream(file))
})

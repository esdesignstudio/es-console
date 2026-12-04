import FigmaCapture from '../../../models/FigmaCapture'
import { connectDb } from '../../../../../../server/utils/db'
import { requireToolsUser } from '../../../utils/toolsUser'
import { queueSnapshot } from '../../../utils/figmaCapture/queue'

const ID_RE = /^[0-9a-f]{24}$/i

export default defineEventHandler(async (event) => {
  await requireToolsUser(event)
  await connectDb()

  const id = getRouterParam(event, 'id') || ''
  if (!ID_RE.test(id)) throw createError({ statusCode: 400, statusMessage: 'ID 格式不正確' })

  const c: any = await FigmaCapture.findById(id).lean()
  if (!c) throw createError({ statusCode: 404, statusMessage: '找不到這筆擷取紀錄' })

  let queuePosition: number | null = null
  if (c.status === 'queued' || c.status === 'running') {
    const snap = queueSnapshot()
    if (snap.running === id) queuePosition = 0
    else {
      const idx = snap.waiting.indexOf(id)
      queuePosition = idx >= 0 ? idx + 1 : (c.status === 'running' ? 0 : null)
    }
  }

  return {
    success: true,
    data: {
      id: String(c._id),
      url: c.url,
      source: c.source ?? 'url',
      label: c.label,
      batchId: c.batchId,
      status: c.status,
      progress: c.progress,
      error: c.error,
      importCode: c.importCode,
      viewports: c.viewports,
      fonts: c.fonts,
      imageCount: c.imageCount,
      failedImageCount: c.failedImageCount,
      createdByName: c.createdByName,
      createdAt: c.createdAt,
      queuePosition,
    },
  }
})

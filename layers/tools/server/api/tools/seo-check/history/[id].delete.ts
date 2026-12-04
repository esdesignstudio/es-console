import mongoose from 'mongoose'
import { connectDb } from '../../../../../../../server/utils/db'
import { recordAudit, requestIp } from '../../../../../../../server/utils/audit'
import { SeoCheckHistory } from '../../../../models/SeoCheckHistory'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const id = getRouterParam(event, 'id') || ''
  if (!mongoose.isValidObjectId(id)) throw createError({ statusCode: 400, statusMessage: 'ID 格式不正確' })
  await connectDb()

  const record = await SeoCheckHistory.findById(id)
  if (!record) throw createError({ statusCode: 404, statusMessage: '找不到這筆檢查記錄' })
  await record.deleteOne()

  await recordAudit({
    actor: { sub: user.sub, name: user.name },
    module: 'tools',
    action: 'seo.deleteHistory',
    target: record.targetUrl,
    result: 'ok',
    ip: requestIp(event),
  })
  return { success: true }
})

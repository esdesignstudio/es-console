import mongoose from 'mongoose'
import { connectDb } from '../../../../../../../server/utils/db'
import { SeoCheckHistory } from '../../../../models/SeoCheckHistory'

export default defineEventHandler(async (event) => {
  await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const id = getRouterParam(event, 'id') || ''
  if (!mongoose.isValidObjectId(id)) throw createError({ statusCode: 400, statusMessage: 'ID 格式不正確' })
  await connectDb()

  const record = await SeoCheckHistory.findById(id).lean()
  if (!record) throw createError({ statusCode: 404, statusMessage: '找不到這筆檢查記錄' })
  return { success: true, data: record }
})

import { connectDb } from '../../../../../../../server/utils/db'
import { SeoCheckHistory } from '../../../../models/SeoCheckHistory'

export default defineEventHandler(async (event) => {
  await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  await connectDb()

  const query = getQuery(event)
  const page = Math.max(parseInt(query.page as string) || 1, 1)
  const limit = Math.min(Math.max(parseInt(query.limit as string) || 20, 1), 100)
  const skip = (page - 1) * limit

  const [history, total] = await Promise.all([
    SeoCheckHistory.find().select('-report').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    SeoCheckHistory.countDocuments(),
  ])
  const totalPages = Math.ceil(total / limit)

  return {
    success: true,
    data: {
      history,
      pagination: { page, limit, total, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
    },
  }
})

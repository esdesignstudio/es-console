import FigmaCapture from '../../../models/FigmaCapture'
import { connectDb } from '../../../../../../server/utils/db'
import { requireToolsUser } from '../../../utils/toolsUser'

export default defineEventHandler(async (event) => {
  const { user } = await requireToolsUser(event)
  await connectDb()

  const query = getQuery(event)
  const mine = String(query.mine ?? '1') !== '0'
  const page = Math.max(parseInt(query.page as string) || 1, 1)
  const limit = Math.min(Math.max(parseInt(query.limit as string) || 20, 1), 100)
  const skip = (page - 1) * limit
  const filter = mine ? { createdByUserId: user._id } : {}

  const [rows, total] = await Promise.all([
    FigmaCapture.find(filter)
      .select('-fonts')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    FigmaCapture.countDocuments(filter),
  ])

  // 舊紀錄沒有 source 欄位 → 視為 url
  const captures = rows.map((c: any) => ({ ...c, source: c.source ?? 'url' }))
  const totalPages = Math.ceil(total / limit)

  return {
    success: true,
    data: {
      captures,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    },
  }
})

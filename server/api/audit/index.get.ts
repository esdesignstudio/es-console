// 操作紀錄列表（唯讀；沒有修改、刪除的 API）。
import { getQuery } from 'h3'
import { AuditEntry } from '../../models/AuditEntry'
import { auditQuery } from '../../utils/audit'
import { connectDb } from '../../utils/db'

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

export default defineEventHandler(async (event) => {
  await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const q = getQuery(event)
  const page = Math.max(1, Math.floor(Number(str(q.page)) || 1))
  const { filter, skip, limit } = auditQuery({ module: str(q.module), target: str(q.target), actor: str(q.actor), page })
  try {
    await connectDb()
    const [items, total] = await Promise.all([
      AuditEntry.find(filter).sort({ at: -1 }).skip(skip).limit(limit).lean(),
      AuditEntry.countDocuments(filter),
    ])
    return {
      items: items.map(({ _id, ...rest }) => ({ id: String(_id), ...rest })),
      total,
      page,
    }
  } catch (e) {
    console.error('[es-console] 讀取操作紀錄失敗', e instanceof Error ? e.message : 'unknown')
    throw createError({ statusCode: 503, statusMessage: '操作紀錄暫時無法讀取', data: { error: 'audit_unavailable' } })
  }
})

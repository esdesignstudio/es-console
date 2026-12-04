/**
 * 排程任務：依保留天數刪除過期的網頁轉 Figma 擷取紀錄與其資料夾，
 * 並清掉超過 1 天、沒有對應 DB 紀錄的孤兒資料夾。
 */
import { join } from 'node:path'
import FigmaCapture from '../../models/FigmaCapture'
import { connectDb } from '../../../../../server/utils/db'
import { removeCapture } from '../../utils/figmaCapture/storage'
import { sweepOrphanCaptureDirs } from '../../utils/figmaCapture/sweep'

export default defineTask({
  meta: {
    name: 'cleanup:figma-captures',
    description: '刪除超過保留天數的網頁轉 Figma 擷取紀錄',
  },
  async run() {
    const start = Date.now()
    try {
      await connectDb()
      const raw = parseInt(String(useRuntimeConfig().figmaCaptureRetentionDays), 10)
      const retentionDays = Number.isFinite(raw) && raw > 0 ? raw : 90
      const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000)

      const old = await FigmaCapture.find({ createdAt: { $lt: cutoff } }).select('_id').lean()
      let deleted = 0
      let failed = 0
      for (const doc of old as any[]) {
        const id = String(doc._id)
        try {
          await removeCapture(id)
          await FigmaCapture.deleteOne({ _id: id })
          deleted++
        } catch {
          failed++
        }
      }

      const orphans = await sweepOrphanCaptureDirs({
        root: join(process.cwd(), 'uploads', 'figma-captures'),
        hasRecord: async id => !!(await FigmaCapture.exists({ _id: id })),
      })

      console.log('[cleanup:figma-captures]', JSON.stringify({ retentionDays, found: old.length, deleted, failed, orphanDirsRemoved: orphans.length, durationMs: Date.now() - start }))
      return { result: { retentionDays, deleted, failed, orphanDirsRemoved: orphans.length } }
    } catch (e: any) {
      console.error('[cleanup:figma-captures] 失敗', e?.message)
      return { result: { retentionDays: -1, deleted: 0, failed: -1, orphanDirsRemoved: 0 } }   // -1：整個任務失敗（細節見 log）
    }
  },
})

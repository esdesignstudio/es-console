/**
 * 重啟復原：running → failed；queued 依 createdAt 重新入列。
 * 先註冊擷取 runner，再做復原。
 * MongoDB 不可用時只記 log，不影響 server 啟動。
 */
import { connectDb } from '../../../../server/utils/db'
import FigmaCapture from '../models/FigmaCapture'
import { runCapture } from '../utils/figmaCapture/capture'
import { enqueueCapture, setCaptureRunner } from '../utils/figmaCapture/queue'

export default defineNitroPlugin(async () => {
  setCaptureRunner(runCapture)
  try {
    await connectDb()

    const failed = await FigmaCapture.updateMany(
      { status: 'running' },
      { $set: { status: 'failed', error: '伺服器重新啟動，擷取中斷', finishedAt: new Date() } },
    )

    const queued = await FigmaCapture.find({ status: 'queued' })
      .sort({ createdAt: 1 }).select('_id').lean() as any[]
    for (const c of queued) enqueueCapture(String(c._id))

    if (failed.modifiedCount || queued.length) {
      console.log(`[figma-capture-recover] 中斷 ${failed.modifiedCount} 筆、重新排隊 ${queued.length} 筆`)
    }
  } catch (e: any) {
    console.error('[figma-capture-recover] 復原失敗（不影響 server 啟動）:', e?.message || e)
  }
})

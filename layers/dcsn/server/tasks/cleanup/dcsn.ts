// 每天清理臘腸狗的過期資料：上傳區檔案與紀錄、過期的 OAuth 請求／授權碼／token、超過保留天數的內容快照與 schema 備份、過期沒執行的 schema 計畫。
import { fsDropFiles } from '../../utils/media'
import { runDcsnCleanup } from '../../utils/cleanup'
import { mongoCleanupStore, mongoDropRepo } from '../../utils/deps'

export default defineTask({
  meta: { name: 'cleanup:dcsn', description: '清理臘腸狗過期的上傳檔、OAuth 資料、內容快照、schema 備份與計畫' },
  async run() {
    const start = Date.now()
    const raw = parseInt(String(useRuntimeConfig().dcsnRetentionDays), 10)
    const retentionDays = Number.isFinite(raw) && raw > 0 ? raw : 90
    try {
      const result = await runDcsnCleanup({ drops: mongoDropRepo(), files: fsDropFiles(), store: mongoCleanupStore() }, new Date(), retentionDays)
      console.log('[cleanup:dcsn]', JSON.stringify({ retentionDays, ...result, durationMs: Date.now() - start }))
      return { result: { retentionDays, ...result } }
    } catch (e) {
      console.error('[cleanup:dcsn] 失敗', (e as Error | null)?.name ?? 'unknown')
      return { result: { retentionDays, failed: -1 } } // -1：整個任務失敗（細節見 log）
    }
  },
})

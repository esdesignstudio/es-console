// 每小時檢查所有啟用中的網站。同名任務還在跑時 Nitro 不會再開一輪。
import { checkSite } from '../../utils/checkSite'
import { parseWebhook, sendDiscord } from '../../utils/monitorDiscord'
import { runScheduledChecks } from '../../utils/monitorRun'
import { lastScheduledStatus, listEnabledSites, saveChecks, syncDirectory } from '../../utils/monitorStore'

export default defineTask({
  meta: { name: 'monitor:check-sites', description: '檢查所有監控中的網站，狀態改變時通知 Discord' },
  async run() {
    const start = Date.now()
    const raw = useRuntimeConfig().monitorDiscordWebhook
    const webhook = parseWebhook(raw)
    if (raw && !webhook) console.warn('[monitor] NUXT_MONITOR_DISCORD_WEBHOOK 格式不正確，不會發通知')
    try {
      const summary = await runScheduledChecks({
        directory: async () => (await syncDirectory()).data,
        listEnabled: listEnabledSites,
        lastScheduled: lastScheduledStatus,
        check: url => checkSite(url),
        save: (rows, at) => saveChecks(rows, at, 'scheduled'),
        notify: webhook ? n => sendDiscord(webhook, n) : null,
      })
      console.log('[monitor:check-sites]', JSON.stringify({ ...summary, durationMs: Date.now() - start }))
      return { result: summary }
    }
    catch (e) {
      console.error('[monitor:check-sites] 失敗', (e as Error | null)?.name ?? 'unknown')
      return { result: null }
    }
  },
})

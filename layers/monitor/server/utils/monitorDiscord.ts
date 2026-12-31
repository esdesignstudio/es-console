// Discord 通知。webhook 網址等於密碼：不進 log、回應與操作紀錄。
import { CATEGORY_LABELS, ERROR_LABELS, type CheckResult, type MonitorCategory } from '../../shared/types'

export interface MonitorNotice {
  kind: 'down' | 'recovered'
  site: { name: string; url: string; category: MonitorCategory }
  customer?: string
  project?: string
  result: CheckResult
  at: Date
}

/** 只收 https://discord.com/api/webhooks/<id>/<token>；其他一律當成沒設定。 */
export function parseWebhook(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw.trim() : ''
  return /^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(text) ? text : null
}

export function buildMessage(n: MonitorNotice) {
  const down = n.kind === 'down'
  const field = (name: string, value: string | undefined, inline = true) => (value ? [{ name, value: value.slice(0, 1024), inline }] : [])
  return {
    username: 'SS Console 網站監測',
    // 名稱裡就算有 @everyone 也不標到人
    allowed_mentions: { parse: [] as string[] },
    embeds: [{
      title: `${down ? '網站異常' : '網站已恢復'}：${n.site.name}`.slice(0, 256),
      color: down ? 0xDC2626 : 0x16A34A,
      fields: [
        ...field('網址', n.site.url, false),
        ...field('分類', CATEGORY_LABELS[n.site.category]),
        ...field('客戶', n.customer),
        ...field('專案', n.project),
        ...field('HTTP 狀態', n.result.httpStatus ? String(n.result.httpStatus) : undefined),
        ...field('錯誤', n.result.error && ERROR_LABELS[n.result.error]),
        ...field('回應時間', `${n.result.responseMs} ms`),
      ],
      timestamp: n.at.toISOString(),
    }],
  }
}

/** 失敗重試一次；回傳有沒有送到。 */
export async function sendDiscord(
  webhook: string,
  notice: MonitorNotice,
  { fetchImpl = fetch, sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms)) }: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
): Promise<boolean> {
  const body = JSON.stringify(buildMessage(notice))
  let reason = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    let waitMs = 2000
    try {
      const res = await fetchImpl(webhook, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { 'content-type': 'application/json' }, body })
      if (res.ok) return true
      reason = `HTTP ${res.status}`
      const retryAfter = Number(res.headers.get('retry-after'))
      if (res.status === 429 && retryAfter > 0) waitMs = Math.min(retryAfter * 1000, 30_000)
    }
    catch (e) { reason = (e as Error | null)?.name ?? 'unknown' }
    if (attempt === 0) await sleep(waitMs)
  }
  console.error(`[monitor] Discord 通知沒送到：${notice.site.name}（${notice.kind}，${reason}）`)
  return false
}

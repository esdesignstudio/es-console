// 一輪排程檢查的流程。Mongo、網路、通知都由外面傳入，方便測試。
import type { CheckResult, MonitorCategory, MonitorDirectoryData, MonitorStatus } from '../../shared/types'
import { resolveNames } from './monitorDirectory'
import type { MonitorNotice } from './monitorDiscord'

export interface RunSite { id: string; name: string; url: string; category: MonitorCategory; projectId: string | null; customerId: string | null }
export interface RunDeps {
  /** 讀 Studio Core 名稱；失敗時自己回上次的名稱，不能丟錯。 */
  directory: () => Promise<MonitorDirectoryData | null>
  listEnabled: () => Promise<RunSite[]>
  /** 各項目「上一次排程檢查」的狀態；手動檢查不算，否則有人先按立即檢查就不會通知。 */
  lastScheduled: (ids: string[]) => Promise<Map<string, MonitorStatus>>
  check: (url: string) => Promise<CheckResult>
  /** 寫入紀錄，回傳真的有寫入的項目 id（檢查途中被刪掉的不寫）。 */
  save: (rows: { siteId: string; url: string; result: CheckResult }[], at: Date) => Promise<Set<string>>
  /** null = 不通知（webhook 沒設）。 */
  notify: ((n: MonitorNotice) => Promise<boolean>) | null
  now?: () => Date
}
export interface RunSummary { checked: number; up: number; warning: number; down: number; transitions: number; notified: number }

export function transitionOf(prev: MonitorStatus | undefined, next: MonitorStatus): MonitorNotice['kind'] | null {
  if (!prev) return null
  if (next === 'down') return prev === 'down' ? null : 'down'
  return prev === 'down' ? 'recovered' : null
}

/** 單一網站的意外只算它自己異常，不讓整輪失敗。 */
const unexpected = (e: unknown): CheckResult => {
  console.error('[monitor] 檢查時發生意外', (e as Error | null)?.name ?? 'unknown')
  return { status: 'down', httpStatus: 0, responseMs: 0, redirectCount: 0, finalUrl: '', error: 'NETWORK_ERROR' }
}

export async function runScheduledChecks(deps: RunDeps): Promise<RunSummary> {
  const [directory, sites] = await Promise.all([deps.directory(), deps.listEnabled()])
  const summary: RunSummary = { checked: 0, up: 0, warning: 0, down: 0, transitions: 0, notified: 0 }
  if (!sites.length) return summary

  const prev = await deps.lastScheduled(sites.map(s => s.id))
  const rows = await Promise.all(sites.map(async site => ({ site, result: await deps.check(site.url).catch(unexpected) })))
  const at = deps.now?.() ?? new Date()
  const saved = await deps.save(rows.map(r => ({ siteId: r.site.id, url: r.site.url, result: r.result })), at)

  for (const { site, result } of rows) {
    if (!saved.has(site.id)) continue
    summary.checked++
    summary[result.status]++
    const kind = transitionOf(prev.get(site.id), result.status)
    if (!kind) continue
    summary.transitions++
    const names = resolveNames(site, directory)
    // 一則一則送，避免撞到 Discord 的頻率限制
    if (await deps.notify?.({ kind, site, customer: names.customer?.name, project: names.project?.name, result, at })) summary.notified++
  }
  return summary
}

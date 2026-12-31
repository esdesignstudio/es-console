// Mongo 與設定的接線：監控項目、檢查紀錄、名稱快取。
import mongoose from 'mongoose'
import { connectDb } from '../../../../server/utils/db'
import { ssoConfigOf } from '../../../../server/utils/ssoClient'
import type { CheckResult, HistoryPoint, LatestCheck, MonitorDirectoryData, MonitorSiteView, MonitorStatus } from '../../shared/types'
import { HealthCheckLog, type HealthCheckLogDoc } from '../models/HealthCheckLog'
import { MonitorDirectory } from '../models/MonitorDirectory'
import { MonitoredSite, type MonitoredSiteDoc } from '../models/MonitoredSite'
import { checkSite } from './checkSite'
import { fetchDirectory, parseDirectory, resolveNames } from './monitorDirectory'
import type { RunSite } from './monitorRun'

type SiteRow = MonitoredSiteDoc & { _id: mongoose.Types.ObjectId }
type LogRow = HealthCheckLogDoc & { _id: mongoose.Types.ObjectId }
const DIRECTORY_ID = 'studio-core'
const DAY_MS = 86_400_000

export async function cachedDirectory(): Promise<MonitorDirectoryData | null> {
  await connectDb()
  return parseDirectory((await MonitorDirectory.findById(DIRECTORY_ID).lean())?.data)
}

/** 向 Studio Core 讀名稱並存起來；讀不到就回上次的。 */
export async function syncDirectory(): Promise<{ data: MonitorDirectoryData | null; fresh: boolean }> {
  await connectDb()
  let data: MonitorDirectoryData
  try { data = await fetchDirectory(ssoConfigOf(useRuntimeConfig())) }
  catch (e) {
    console.warn(`[monitor] 讀不到 Studio Core 的客戶與專案名稱，沿用上次的：${(e as Error).message}`)
    return { data: await cachedDirectory(), fresh: false }
  }
  await MonitorDirectory.updateOne({ _id: DIRECTORY_ID }, { $set: { data, fetchedAt: new Date() } }, { upsert: true })
  return { data, fresh: true }
}

/** 剛部署、還沒有任何名稱時先向 Studio Core 讀一次，不用等下一次排程；讀不到的話 5 分鐘內不再試，免得每次開頁面都卡住。 */
let firstSyncAt = 0
async function namesForView(): Promise<MonitorDirectoryData | null> {
  const cached = await cachedDirectory()
  if (cached || Date.now() - firstSyncAt < 5 * 60_000) return cached
  firstSyncAt = Date.now()
  return (await syncDirectory()).data
}

export async function listEnabledSites(): Promise<RunSite[]> {
  await connectDb()
  const rows = await MonitoredSite.find({ enabled: true }).lean<SiteRow[]>()
  return rows.map(s => ({ id: String(s._id), name: s.name, url: s.url, category: s.category, projectId: s.projectId ?? null, customerId: s.customerId ?? null }))
}

export async function lastScheduledStatus(ids: string[]): Promise<Map<string, MonitorStatus>> {
  const rows = await Promise.all(ids.map(id =>
    HealthCheckLog.findOne({ siteId: id, source: 'scheduled' }).sort({ checkedAt: -1 }).select('status').lean<{ status: MonitorStatus }>()))
  const out = new Map<string, MonitorStatus>()
  rows.forEach((r, i) => { if (r) out.set(ids[i]!, r.status) })
  return out
}

/** 只寫入還存在、網址也沒被改掉的項目。 */
export async function saveChecks(rows: { siteId: string; url: string; result: CheckResult }[], at: Date, source: 'scheduled' | 'manual'): Promise<Set<string>> {
  const alive = await MonitoredSite.find({ _id: { $in: rows.map(r => r.siteId) } }).select('url').lean<{ _id: unknown; url: string }[]>()
  const urls = new Map(alive.map(s => [String(s._id), s.url]))
  const keep = rows.filter(r => urls.get(r.siteId) === r.url)
  if (keep.length) await HealthCheckLog.insertMany(keep.map(r => ({ ...r.result, siteId: r.siteId, url: r.url, checkedAt: at, source })))
  return new Set(keep.map(r => r.siteId))
}

export async function checkNow(site: { id: string; url: string }, totalMs?: number): Promise<void> {
  const result = await checkSite(site.url, { totalMs })
  await saveChecks([{ siteId: site.id, url: site.url, result }], new Date(), 'manual')
}

/** 新增或改網址後在背景檢查，不擋回應。 */
export function checkInBackground(site: { id: string; url: string }): void {
  checkNow(site).catch(e => console.error('[monitor] 背景檢查失敗', (e as Error | null)?.name ?? 'unknown'))
}

const latestOf = (l: LogRow): LatestCheck => ({
  checkedAt: l.checkedAt.toISOString(),
  status: l.status,
  httpStatus: l.httpStatus ?? 0,
  responseMs: l.responseMs ?? 0,
  redirectCount: l.redirectCount ?? 0,
  finalUrl: l.finalUrl ?? '',
  tlsIssuer: l.tlsIssuer ?? undefined,
  tlsExpiresAt: l.tlsExpiresAt?.toISOString(),
  tlsDaysUntilExpiry: l.tlsDaysUntilExpiry ?? undefined,
  server: l.server ?? undefined,
  title: l.title ?? undefined,
  error: (l.error ?? undefined) as LatestCheck['error'],
})
const pointOf = (l: LogRow): HistoryPoint => ({
  t: l.checkedAt.toISOString(), s: l.status, code: l.httpStatus ?? undefined, ms: l.responseMs ?? undefined, tls: l.tlsDaysUntilExpiry ?? undefined, err: l.error ?? undefined,
})

/** 監控項目加上名稱與最近 24 小時的紀錄。 */
export async function siteViews(filter: { _id?: string } = {}): Promise<MonitorSiteView[]> {
  await connectDb()
  const [sites, directory] = await Promise.all([MonitoredSite.find(filter).sort({ createdAt: -1 }).lean<SiteRow[]>(), namesForView()])
  const logs = await HealthCheckLog.find({ siteId: { $in: sites.map(s => s._id) }, checkedAt: { $gte: new Date(Date.now() - DAY_MS) } })
    .sort({ checkedAt: 1 }).lean<LogRow[]>()
  const bySite = new Map<string, LogRow[]>()
  for (const l of logs) {
    const k = String(l.siteId)
    const list = bySite.get(k)
    if (list) list.push(l)
    else bySite.set(k, [l])
  }
  return sites.map((s) => {
    const history = bySite.get(String(s._id)) ?? []
    const last = history.at(-1)
    return {
      id: String(s._id), name: s.name, url: s.url, enabled: s.enabled, category: s.category, notes: s.notes ?? '',
      projectId: s.projectId ?? null, customerId: s.customerId ?? null,
      ...resolveNames(s, directory),
      latest: last ? latestOf(last) : null,
      history24h: history.map(pointOf),
    }
  })
}

export async function findSite(id: string | undefined) {
  if (!id || !mongoose.isValidObjectId(id)) throw createError({ statusCode: 400, data: { message: '監控項目 ID 不正確' } })
  await connectDb()
  const site = await MonitoredSite.findById(id)
  if (!site) throw createError({ statusCode: 404, data: { message: '找不到監控項目' } })
  return site
}

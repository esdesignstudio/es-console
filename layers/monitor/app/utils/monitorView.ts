// 狀態頁的純計算：長條格子、異常原因、事件摺疊、排序、時間文字。卡片、詳情、全螢幕共用。
import { CATEGORY_LABELS, ERROR_LABELS, type CheckErrorCode, type HistoryPoint, type LatestCheck, type MonitorSiteView, type MonitorStatus } from '../../shared/types'

export type DisplayStatus = MonitorStatus | 'unknown'
export const STATUS_LABELS: Record<DisplayStatus, string> = { up: '正常', warning: '警告', down: '異常', unknown: '未檢測' }
export const DAY_MS = 86_400_000
export const CELLS = 96
const CELL_MS = DAY_MS / CELLS

export const statusOf = (s: Pick<MonitorSiteView, 'latest'>): DisplayStatus => s.latest?.status ?? 'unknown'
export const errorText = (code: string) => ERROR_LABELS[code as CheckErrorCode] ?? code

const pad = (n: number) => String(n).padStart(2, '0')
export function dateText(v: string | number | Date): string {
  const d = new Date(v)
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}`
}
export function shortTime(v: string | number | Date): string {
  const d = new Date(v)
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export function relativeTime(iso: string, now: number): string {
  const mins = Math.floor((now - new Date(iso).getTime()) / 60_000)
  if (mins < 1) return '剛剛'
  if (mins < 60) return `${mins} 分鐘前`
  const hrs = Math.floor(mins / 60)
  return hrs < 24 ? `${hrs} 小時前` : `${Math.floor(hrs / 24)} 天前`
}
export function durationText(mins: number): string {
  if (mins < 60) return `${mins} 分`
  return mins % 60 ? `${Math.floor(mins / 60)} 時 ${mins % 60} 分` : `${mins / 60} 時`
}

/** 這筆紀錄為什麼不是正常。 */
export function reasonOf(p: HistoryPoint): string {
  if (p.s === 'up') return '正常'
  const parts: string[] = []
  if (p.err) parts.push(errorText(p.err))
  else if (p.code && p.code >= 400) parts.push(`HTTP ${p.code}`)
  if (p.tls !== undefined && p.tls < 30) parts.push(`TLS 剩 ${p.tls} 天`)
  if (!p.err && p.ms !== undefined && p.ms > 3000) parts.push(`回應 ${p.ms}ms（慢）`)
  return parts.join('、') || (p.s === 'warning' ? '轉址過多' : '異常')
}

/** 卡片上取代毫秒數的錯誤文字；沒有錯誤回空字串。 */
export function latestError(l: LatestCheck): string {
  if (l.error) return errorText(l.error)
  return l.status === 'down' ? `HTTP ${l.httpStatus}` : ''
}

/** 副標：客戶（詳情再加專案）；沒有名稱時用分類。 */
export function subtitleOf(s: Pick<MonitorSiteView, 'category' | 'customer' | 'project'>, withProject = false): string {
  if (!s.customer) return CATEGORY_LABELS[s.category]
  return withProject && s.project ? `${s.customer.name} · ${s.project.name}` : s.customer.name
}

export interface UptimeCell { s: MonitorStatus | 'none'; tip: string }
/** 24 小時切成 96 格，每格取最壞的狀態。 */
export function uptimeCells(history: HistoryPoint[], now: number): UptimeCell[] {
  const start = now - DAY_MS
  const rank = { none: 0, up: 1, warning: 2, down: 3 } as const
  const cells: UptimeCell[] = Array.from({ length: CELLS }, (_, i) => ({ s: 'none', tip: `${shortTime(start + i * CELL_MS)} · 無資料` }))
  for (const p of history) {
    const t = new Date(p.t).getTime()
    if (t < start) continue
    // 主機時鐘比瀏覽器快一點時，剛檢查完的那筆會落在「未來」，算進最後一格
    const i = Math.min(CELLS - 1, Math.floor((t - start) / CELL_MS))
    if (rank[p.s] > rank[cells[i]!.s]) cells[i] = { s: p.s, tip: `${shortTime(p.t)} · ${reasonOf(p)}` }
  }
  return cells
}
export function uptimeSummary(history: HistoryPoint[]): string {
  if (!history.length) return '過去 24 小時無資料'
  const up = history.filter(p => p.s === 'up').length
  return `過去 24 小時：${up}/${history.length} 次正常（${((up / history.length) * 100).toFixed(1)}%）`
}

export interface Incident { status: 'warning' | 'down'; reason: string; startAt: string; endAt: string; count: number; minutes: number }
/** 連續、同狀態同原因的紀錄合併成一筆，最新的在前。中間恢復過就分成兩筆。 */
export function incidentsOf(history: HistoryPoint[]): Incident[] {
  const out: Incident[] = []
  let open: Incident | null = null
  for (const p of history) {
    if (p.s === 'up') { open = null; continue }
    // TLS 天數、毫秒數每次都會變，用種類判斷是不是同一件事
    const reason = reasonOf(p)
    if (open && open.status === p.s && kindOf(open.reason) === kindOf(reason)) {
      open.endAt = p.t
      open.reason = reason
      open.count++
      open.minutes = Math.round((new Date(p.t).getTime() - new Date(open.startAt).getTime()) / 60_000)
    }
    else {
      open = { status: p.s, reason, startAt: p.t, endAt: p.t, count: 1, minutes: 0 }
      out.push(open)
    }
  }
  return out.reverse()
}
const kindOf = (reason: string) => reason.replace(/TLS 剩 -?\d+ 天/, 'TLS').replace(/回應 \d+ms/, '回應')

export function countStatuses(sites: Pick<MonitorSiteView, 'latest'>[]): Record<DisplayStatus, number> {
  const c = { up: 0, warning: 0, down: 0, unknown: 0 }
  for (const s of sites) c[statusOf(s)]++
  return c
}
const ORDER: Record<DisplayStatus, number> = { down: 0, warning: 1, up: 2, unknown: 3 }
/** 有問題的排前面，再依客戶、名稱。 */
export function sortSites<T extends Pick<MonitorSiteView, 'latest' | 'name' | 'customer'>>(sites: T[]): T[] {
  const key = (s: T) => (s.customer?.name ?? '') + s.name
  return [...sites].sort((a, b) => ORDER[statusOf(a)] - ORDER[statusOf(b)] || key(a).localeCompare(key(b), 'zh-Hant'))
}

// 台北日期、用量百分比與顏色的純函式（搬自 StudioCore feature/ai-service 的 useAiService.ts）。
// 不依賴 Nuxt，給 test/aiDates.test.ts 直接測。
import type { AiSite } from '../../shared/types'

// 服務存的是時刻；畫面上一律用台北的日曆日，期末顯示「最後一天」（含）。
const TAIPEI_OFFSET_MS = 8 * 3600 * 1000
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** RFC3339 時刻 → 台北日曆日 'YYYY-MM-DD'；空值或格式錯誤回 '' */
export function toTaipeiDate(iso: string | null | undefined): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return ''
  return new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 10)
}

/** 'YYYY-MM-DD' 加減天數（純日曆運算，不受執行環境時區影響）；格式錯誤回 '' */
export function addDays(date: string, days: number): string {
  const m = DATE_RE.exec(date)
  if (!m) return ''
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days)).toISOString().slice(0, 10)
}

/** 台北某日 00:00 的 RFC3339 */
export function taipeiMidnight(date: string): string {
  return `${date}T00:00:00+08:00`
}

/** 畫面的期間（起日、最後一天，皆含）→ 送給服務的 period_start / period_end（不含的結束時刻） */
export function periodToApi(start: string, lastDay: string): { period_start: string, period_end: string } {
  if (!DATE_RE.test(start) || !DATE_RE.test(lastDay)) throw new Error('invalid_date')
  return { period_start: taipeiMidnight(start), period_end: taipeiMidnight(addDays(lastDay, 1)) }
}

/** 服務的 period_start / period_end → 畫面的 { start, end }（end 是最後一天，含）；未設定給空字串 */
export function periodFromApi(start: string | null | undefined, end: string | null | undefined): { start: string, end: string } {
  const s = toTaipeiDate(start)
  const e = toTaipeiDate(end)
  return { start: s, end: e ? addDays(e, -1) : '' }
}

/** 期末日（含）顯示字串；未設定回 '' */
export function periodLastDay(end: string | null | undefined): string {
  return periodFromApi(null, end).end
}

/** 用量查詢的 from/to：畫面上的最後一天（含）→ 服務的 to（不含） */
export function usageQuery(range: { start: string, end: string }): { from?: string, to?: string } {
  if (!range.start || !range.end) return {}
  return { from: range.start, to: addDays(range.end, 1) }
}

/** 與服務端相同的預設用量區間（end 為最後一天）：有期間就用期間，否則為含本月在內的近 12 個月 */
export function defaultUsageRange(site: Pick<AiSite, 'period_start' | 'period_end'> | null, now: Date = new Date()): { start: string, end: string } {
  if (site?.period_start && site?.period_end) return periodFromApi(site.period_start, site.period_end)
  const today = toTaipeiDate(now.toISOString())
  const [y, m] = today.split('-').map(Number) as [number, number]
  const nextMonthFirst = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
  const start = new Date(Date.UTC(y - 1, m, 1)).toISOString().slice(0, 10)
  return { start, end: addDays(nextMonthFirst, -1) }
}

/** 已用 / 額度 的百分比；額度 ≤ 0 回 null（未設定額度） */
export function usagePercent(used: number, quota: number): number | null {
  if (!quota || quota <= 0) return null
  return (used / quota) * 100
}

/** 80% 以下綠、超過 80% 橘、超過 100% 紅；額度未設定（null）用橘色 */
export function usageColor(pct: number | null): 'success' | 'warning' | 'error' {
  if (pct === null) return 'warning'
  if (pct > 100) return 'error'
  if (pct > 80) return 'warning'
  return 'success'
}

export function formatUsd(n: number | null | undefined): string {
  return `$${(Number(n) || 0).toFixed(2)}`
}

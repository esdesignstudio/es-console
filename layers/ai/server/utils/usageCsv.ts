// 用量匯出：CSV 組裝、月份區間處理，以及「撈各站台用量並記操作紀錄」的流程。
import { createError } from 'h3'
import type { AiSite, AiUsageMonth } from '../../shared/types'
import type { SiteDeps } from './siteService'
import { assertAuditReady } from './siteService'
import { AI_SITE_ID_RE } from './aiAdmin'

export interface UsageRow {
  month: string
  site: Pick<AiSite, 'site_id' | 'name' | 'customer_id'>
  usage: AiUsageMonth
}

export const USAGE_CSV_HEADER = ['月份', '站台ID', '站台名稱', '客戶ID', '呼叫次數', '輸入token', '輸出token', '快取讀token', '快取寫token', '成本USD']

const bad = (message: string) => createError({ statusCode: 400, statusMessage: 'bad_request', message })

// 文字欄位以 = + - @ Tab CR 開頭時，Excel 會當公式執行；前面補 '。數字欄位不處理。
const text = (v: string): string => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v)

const cell = (v: string | number): string => {
  const s = String(v)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function buildUsageCsv(rows: UsageRow[]): string {
  const lines = [USAGE_CSV_HEADER.map(cell).join(',')]
  for (const r of rows) {
    const u = r.usage
    lines.push([
      r.month, text(r.site.site_id), text(r.site.name), text(r.site.customer_id),
      u.calls, u.input_tokens, u.output_tokens, u.cache_read_tokens, u.cache_write_tokens, u.cost_usd.toFixed(6),
    ].map(cell).join(','))
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n'
}

export function usageCsvFilename(from: string, to: string): string {
  return `es-ai-usage-${from.replace('-', '')}-${to.replace('-', '')}.csv`
}

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/

function taipeiMonth(now: Date): string {
  const t = new Date(now.getTime() + 8 * 3600_000)
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}`
}

function oneMonth(v: unknown, fallback: string, label: string): string {
  if (v === undefined || v === null || v === '') return fallback
  if (typeof v !== 'string' || !MONTH_RE.test(v)) throw bad(`${label}格式必須是 YYYY-MM`)
  return v
}

export function parseMonthRange(from: unknown, to: unknown, now: Date = new Date()): { from: string, to: string } {
  const cur = taipeiMonth(now)
  const f = oneMonth(from, cur, '起始月份')
  const t = oneMonth(to, cur, '結束月份')
  if (f > t) throw bad('起始月份不能晚於結束月份')
  return { from: f, to: t }
}

export function monthRangeToQuery(r: { from: string, to: string }): { from: string, to: string } {
  const [y, m] = r.to.split('-').map(Number) as [number, number]
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
  return { from: `${r.from}-01`, to: `${next}-01` }
}

/** sites 查詢參數：逗號分隔；只收字串；空值代表全部。 */
export function parseSitesParam(v: unknown): string[] | null {
  if (v === undefined || v === '') return null
  if (typeof v !== 'string') throw bad('sites 參數格式不正確')
  const ids = [...new Set(v.split(',').map(s => s.trim()).filter(Boolean))]
  for (const id of ids) {
    if (!AI_SITE_ID_RE.test(id)) throw createError({ statusCode: 400, statusMessage: 'invalid_site_id', message: '站台代號格式不正確' })
  }
  return ids.length ? ids : null
}

const errorCodeOf = (e: unknown): string => {
  const m = (e as any)?.statusMessage
  return typeof m === 'string' && m ? m : 'unknown'
}

/** 撈用量、組 CSV 並記一筆 usage.export。回傳檔名與內容。 */
export async function exportUsageCsv(d: SiteDeps, q: { from: unknown, to: unknown, sites: unknown }): Promise<{ filename: string, csv: string }> {
  const range = parseMonthRange(q.from, q.to)
  const wanted = parseSitesParam(q.sites)
  await assertAuditReady(d)
  const common = { actor: d.actor, module: 'ai', action: 'usage.export' as const, ip: d.ip, target: wanted ? wanted.join(',') : '*' }
  try {
    const all = await d.admin<AiSite[]>('/sites', { method: 'GET' })
    const picked = (wanted ? all.filter(s => wanted.includes(s.site_id)) : [...all])
      .sort((a, b) => (a.site_id < b.site_id ? -1 : a.site_id > b.site_id ? 1 : 0))
    const query = monthRangeToQuery(range)
    const rows: UsageRow[] = []
    for (const s of picked) {
      const res = await d.admin<{ months: AiUsageMonth[] }>(`/sites/${s.site_id}/usage`, { method: 'GET', query })
      const months = [...(res?.months ?? [])].sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0))
      for (const usage of months) {
        rows.push({ month: usage.month, site: { site_id: s.site_id, name: s.name, customer_id: s.customer_id }, usage })
      }
    }
    const csv = buildUsageCsv(rows)
    await d.audit({ ...common, result: 'ok', changes: { range: [null, `${range.from}~${range.to}`] } })
    return { filename: usageCsvFilename(range.from, range.to), csv }
  } catch (e) {
    await d.audit({ ...common, result: 'error', errorCode: errorCodeOf(e) })
    throw e
  }
}

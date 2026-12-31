// 監控項目的輸入檢查。錯誤用 statusMessage 之外的 data.message 給前端顯示中文。
import { createError } from 'h3'
import { MONITOR_CATEGORIES, type MonitorCategory, type MonitorSiteInput } from '../../shared/types'
import type { HostLookup } from '../../../tools/server/utils/ssrf'
import { assertCheckable, errorCodeOf } from './checkSite'

export const badRequest = (message: string) => createError({ statusCode: 400, message, data: { message } })

export function parseMonitorSite(body: unknown): MonitorSiteInput {
  const b = (body ?? {}) as Record<string, unknown>
  const text = (k: string) => (typeof b[k] === 'string' ? (b[k] as string).trim() : '')
  const name = text('name')
  if (!name || name.length > 200) throw badRequest('名稱必填，最多 200 字')
  const url = text('url')
  let parsed: URL | null = null
  try { parsed = new URL(url) } catch { /* 下面一起擋 */ }
  if (!parsed || !/^https?:$/.test(parsed.protocol) || url.length > 2048) throw badRequest('網址需為 http:// 或 https:// 開頭')
  if (parsed.username || parsed.password) throw badRequest('網址不能包含帳號密碼')
  const category = b.category as MonitorCategory
  if (!MONITOR_CATEGORIES.includes(category)) throw badRequest('分類不正確')
  const ref = (k: string): string | null => {
    const v = text(k)
    if (!v) return null
    if (!/^[0-9a-f]{24}$/i.test(v)) throw badRequest('關聯的客戶或專案不正確')
    return v
  }
  const notes = text('notes')
  if (notes.length > 2000) throw badRequest('備註最多 2000 字')
  return { name, url, category, projectId: ref('projectId'), customerId: ref('customerId'), notes, enabled: b.enabled !== false }
}

/** 指向內網就擋；DNS 還沒設好的網域照樣可以先建。 */
export async function rejectPrivateUrl(url: string, lookup?: HostLookup): Promise<void> {
  try { await assertCheckable(url, lookup) }
  catch (e) { if (errorCodeOf(e) === 'BLOCKED_URL') throw badRequest('網址指向內網位址，Console 不能檢查') }
}

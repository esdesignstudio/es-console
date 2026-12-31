// 操作紀錄的純函式與寫入。寫入前一律先去掉機密欄位。
import type { H3Event } from 'h3'
import { getRequestHeader } from 'h3'
import { AuditEntry } from '../models/AuditEntry'
import mongoose from 'mongoose'
import { connectDb } from './db'

export type AuditAction = 'site.create' | 'site.update' | 'site.suspend' | 'site.resume' | 'site.setKey' | 'site.rotateToken' | 'usage.export' | 'seo.deleteHistory' | 'figma.deleteCapture' | 'figma.revokeToken'
  | 'monitor.site.create' | 'monitor.site.update' | 'monitor.site.delete'
  | 'dcsn.site.create' | 'dcsn.site.update' | 'dcsn.site.open' | 'dcsn.site.close' | 'dcsn.site.write_blocked'
  | 'dcsn.content.write' | 'dcsn.content.create' | 'dcsn.content.publish' | 'dcsn.content.restore'
  | 'dcsn.media.upload' | 'dcsn.media.drop' | 'dcsn.category.create'
  | 'dcsn.schema.propose' | 'dcsn.schema.approve' | 'dcsn.schema.reject' | 'dcsn.schema.execute' | 'dcsn.schema.restore'
  | 'dcsn.oauth.connect' | 'dcsn.oauth.revoke' | 'dcsn.oauth.admin_revoke'

export interface AuditInput {
  actor: { sub: string; name: string }
  module: string
  action: AuditAction
  target: string
  changes?: Record<string, [unknown, unknown]>
  result: 'ok' | 'error'
  errorCode?: string
  ip: string
}

export const AUDIT_PAGE_SIZE = 50
export const AUDIT_MAX_PAGE = 10000

/** 頁碼正規化：非安全整數或小於 1 當成 1，超過上限就取上限。 */
export function normalizePage(page: unknown): number {
  const n = typeof page === 'number' ? page : Number.NaN
  if (!Number.isSafeInteger(n) || n < 1) return Number.isFinite(n) && n > AUDIT_MAX_PAGE ? AUDIT_MAX_PAGE : 1
  return Math.min(n, AUDIT_MAX_PAGE)
}

/** 只列有變的欄位。 */
export function diffChanges(before: Record<string, unknown>, after: Record<string, unknown>, fields: string[]): Record<string, [unknown, unknown]> {
  const out: Record<string, [unknown, unknown]> = {}
  for (const f of fields) {
    if (JSON.stringify(before[f]) !== JSON.stringify(after[f])) out[f] = [before[f], after[f]]
  }
  return out
}

const SECRET_NAME = /key|token|secret|password/i

/** 移除鍵名含 key、token、secret、password 的欄位（anthropic_key_last4 例外）。 */
export function sanitizeChanges(changes: Record<string, [unknown, unknown]>): Record<string, [unknown, unknown]> {
  const out: Record<string, [unknown, unknown]> = {}
  for (const [k, v] of Object.entries(changes)) {
    if (k !== 'anthropic_key_last4' && SECRET_NAME.test(k)) continue
    out[k] = v
  }
  return out
}

export function auditQuery(q: { module?: string; target?: string; actor?: string; page?: number }): { filter: Record<string, unknown>; skip: number; limit: 50 } {
  const filter: Record<string, unknown> = {}
  if (q.module) filter.module = q.module
  if (q.target) filter.target = q.target
  if (q.actor) filter['actor.sub'] = q.actor
  const page = normalizePage(q.page)
  return { filter, skip: (page - 1) * AUDIT_PAGE_SIZE, limit: AUDIT_PAGE_SIZE }
}

/** 來源 IP：nginx 帶的 X-Real-IP，沒有就用連線位址。 */
export function requestIp(event: H3Event): string {
  return getRequestHeader(event, 'x-real-ip')?.trim() || event.node.req.socket?.remoteAddress || ''
}

/** 寫入型操作之前先確認操作紀錄的資料庫連得到（連線 + ping）；失敗就丟錯，呼叫端要擋下操作。 */
export async function ensureAuditStore(): Promise<void> {
  await connectDb()
  const db = mongoose.connection.db
  if (!db) throw new Error('audit store not connected')
  await db.admin().ping()
}

/** 寫入失敗只記 log，不讓原本的操作失敗。 */
export async function recordAudit(input: AuditInput): Promise<void> {
  try {
    await connectDb()
    await AuditEntry.create({
      ...input,
      changes: input.changes ? sanitizeChanges(input.changes) : undefined,
      at: new Date(),
    })
  } catch (e) {
    console.error('[es-console] 寫入操作紀錄失敗', input.action, input.target, e instanceof Error ? e.message : 'unknown')
  }
}

// 站台管理的純邏輯：呼叫 es-ai 並記操作紀錄。授權碼與 Anthropic 金鑰值絕不進紀錄。
import { createError } from 'h3'
import type { AuditInput } from '../../../../server/utils/audit'
import { diffChanges } from '../../../../server/utils/audit'
import type { AiSite, AiSitePatch } from '../../shared/types'

export interface SiteDeps {
  admin: <T>(path: string, init?: { method?: string, body?: unknown, query?: Record<string, string | undefined> }) => Promise<T>
  audit: (input: AuditInput) => Promise<void>
  /** 寫入前確認操作紀錄的資料庫可用；不可用就丟錯（操作不得執行）。 */
  ensureAuditStore: () => Promise<void>
  actor: { sub: string, name: string }
  ip: string
}

export const TOKEN_RESPONSE_HEADERS = { 'Cache-Control': 'no-store' }

const SITE_FIELDS = ['name', 'customer_id', 'status', 'quota_usd', 'period_start', 'period_end']
const PATCH_FIELDS = ['status', 'quota_usd', 'period_start', 'period_end', 'name', 'customer_id'] as const

const bad = (message: string) => createError({ statusCode: 400, statusMessage: 'bad_request', message })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function parseCreateBody(body: unknown): { site_id: string, name: string, customer_id: string } {
  if (!isObj(body)) throw bad('請求內容不正確')
  const { site_id, name, customer_id } = body
  if (typeof site_id !== 'string' || typeof name !== 'string' || typeof customer_id !== 'string') {
    throw bad('站台代號、名稱與客戶代號必須是文字')
  }
  return { site_id, name, customer_id }
}

export function parsePatchBody(body: unknown): AiSitePatch {
  if (!isObj(body)) throw bad('請求內容不正確')
  const out: Record<string, unknown> = {}
  for (const f of PATCH_FIELDS) if (f in body && body[f] !== undefined) out[f] = body[f]
  // es-ai 的 PATCH 不支援清除期間（null 會被當成沒傳），所以只接受字串
  for (const f of ['period_start', 'period_end'] as const) {
    if (f in out && typeof out[f] !== 'string') throw bad('期間格式不正確')
  }
  if ('quota_usd' in out && !(typeof out.quota_usd === 'number' && Number.isFinite(out.quota_usd) && out.quota_usd >= 0)) {
    throw bad('額度必須是 0 以上的數字')
  }
  if ('status' in out && out.status !== 'active' && out.status !== 'suspended') throw bad('狀態必須是 active 或 suspended')
  for (const f of ['name', 'customer_id'] as const) {
    if (f in out && typeof out[f] !== 'string') throw bad('名稱與客戶代號必須是文字')
  }
  if (Object.keys(out).length === 0) throw bad('沒有可更新的欄位')
  return out as AiSitePatch
}

export function parseKeyBody(body: unknown): string {
  const key = isObj(body) && typeof body.key === 'string' ? body.key.trim() : ''
  if (!key) throw bad('請輸入 Anthropic 金鑰')
  return key
}

const errorCodeOf = (e: unknown): string => {
  const m = (e as any)?.statusMessage
  return typeof m === 'string' && m ? m : 'unknown'
}

/** 操作前先確認操作紀錄可寫；不行就 503，且不呼叫 es-ai。 */
export async function assertAuditReady(d: Pick<SiteDeps, 'ensureAuditStore'>): Promise<void> {
  try {
    await d.ensureAuditStore()
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'audit_unavailable', message: '操作紀錄暫時無法寫入，請稍後再試' })
  }
}

/** 執行操作；失敗時記一筆 error 再重新丟出。 */
async function audited<T>(d: SiteDeps, base: Pick<AuditInput, 'action' | 'target'>, run: () => Promise<{ result: T, changes?: AuditInput['changes'], action?: AuditInput['action'] }>): Promise<T> {
  const common = { actor: d.actor, module: 'ai', ip: d.ip }
  await assertAuditReady(d)
  let out: Awaited<ReturnType<typeof run>>
  try {
    out = await run()
  } catch (e) {
    await d.audit({ ...common, ...base, result: 'error', errorCode: errorCodeOf(e) })
    throw e
  }
  await d.audit({ ...common, ...base, action: out.action ?? base.action, result: 'ok', ...(out.changes ? { changes: out.changes } : {}) })
  return out.result
}

export function createSite(d: SiteDeps, body: { site_id: string, name: string, customer_id: string }): Promise<AiSite> {
  return audited(d, { action: 'site.create', target: body.site_id }, async () => {
    const site = await d.admin<AiSite>('/sites', { method: 'POST', body })
    return { result: site, changes: { site_id: [null, body.site_id], name: [null, body.name], customer_id: [null, body.customer_id] } }
  })
}

export function updateSite(d: SiteDeps, id: string, patch: AiSitePatch): Promise<AiSite> {
  const keys = Object.keys(patch)
  const onlyStatus = keys.length === 1 && keys[0] === 'status'
  const action: AuditInput['action'] = onlyStatus && patch.status === 'suspended' ? 'site.suspend'
    : onlyStatus && patch.status === 'active' ? 'site.resume' : 'site.update'
  return audited(d, { action, target: id }, async () => {
    const before = await d.admin<AiSite>(`/sites/${id}`, { method: 'GET' })
    const after = await d.admin<AiSite>(`/sites/${id}`, { method: 'PATCH', body: patch })
    return { result: after, changes: diffChanges(before as any, after as any, SITE_FIELDS) }
  })
}

export function setSiteKey(d: SiteDeps, id: string, key: string): Promise<{ anthropic_key_last4: string }> {
  return audited(d, { action: 'site.setKey', target: id }, async () => {
    const before = await d.admin<AiSite>(`/sites/${id}`, { method: 'GET' })
    const res = await d.admin<{ anthropic_key_last4: string }>(`/sites/${id}/anthropic-key`, { method: 'PUT', body: { key } })
    const result = { anthropic_key_last4: res.anthropic_key_last4 }
    return { result, changes: { anthropic_key_last4: [before.anthropic_key_last4, result.anthropic_key_last4] } }
  })
}

export function rotateSiteToken(d: SiteDeps, id: string): Promise<{ token: string }> {
  return audited(d, { action: 'site.rotateToken', target: id }, async () => {
    const res = await d.admin<{ token: string }>(`/sites/${id}/token`, { method: 'POST' })
    return { result: { token: res.token }, changes: { rotated: [null, true] } }
  })
}

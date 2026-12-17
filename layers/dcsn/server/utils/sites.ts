// 臘腸狗站台登錄與開關的純邏輯：驗證專用帳號、加密存放、打開／關閉，並記操作紀錄。
// 密碼、密文與 token 絕不進回應、log、操作紀錄或錯誤訊息。
// 函式名稱加 Dcsn 前綴：Nitro 會自動匯入 server/utils 的匯出，不能跟 AI layer 的 createSite／updateSite 撞名。
import { createError } from 'h3'
import type { AuditInput } from '../../../../server/utils/audit'
import { diffChanges } from '../../../../server/utils/audit'
import { assertPublicUrl } from '../../../tools/server/utils/ssrf'
import type { DcsnEnv, SiteCreateInput, SitePatchInput, SiteView } from '../../shared/types'
import { OPEN_HOURS, canWrite, isSiteOpen, type OpenHours } from './enabled'
import { decryptSecret, encryptSecret } from './secret'
import { DcsnAuthError, DcsnSession, dropDcsnSession, type SiteCredentials } from './session'

/**
 * 臘腸狗管理員的角色字串（get_login_user 回傳的 role）。
 * 2026-12-10 SIT 實測確認：後台只有 `developer`（畫面顯示「開發者」）是全權角色，
 * 其他角色都是自訂 id、權限另外設定（後台前端 isAdmin 也是 role === 'developer'）。
 */
export const DCSN_ADMIN_ROLES = ['developer'] as const

export interface SiteDoc {
  id: string
  key: string
  name: string
  env: DcsnEnv
  backendUrl: string
  username: string
  passwordEnc: string
  enabledUntil: Date | null
  createdBy: { sub: string, name: string }
  createdAt: Date
  updatedAt: Date
}

export type SiteInsert = Omit<SiteDoc, 'id' | 'createdAt' | 'updatedAt'>

/** 站台儲存層的最小介面：正式用 mongoose（deps.ts），測試用記憶體（test/dcsn/memRepo.ts）。 */
export interface SiteRepo {
  findById(id: string): Promise<SiteDoc | null>
  findByKey(key: string): Promise<SiteDoc | null>
  list(): Promise<SiteDoc[]>
  /** key 重複時丟 409。 */
  insert(doc: SiteInsert): Promise<SiteDoc>
  update(id: string, patch: Partial<SiteInsert>): Promise<SiteDoc | null>
}

export interface LoginCheck { backendUrl: string, username: string, password: string }

export interface SitesDeps {
  repo: SiteRepo
  audit: (input: AuditInput) => Promise<void>
  /** 寫入前確認操作紀錄的資料庫可用；不可用就丟錯（操作不得執行）。 */
  ensureAuditStore: () => Promise<void>
  actor: { sub: string, name: string }
  ip: string
  /** 專用帳號密碼的加密金鑰。 */
  key: string
  verifyLogin: (cred: LoginCheck) => Promise<{ role: string }>
}

const bad = (message: string) => createError({ statusCode: 400, statusMessage: 'bad_request', message })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const KEY_RE = /^[a-z0-9-]{2,40}$/
const URL_MSG = '後端網址必須是公開網址'

/** 驗證候選帳密：用全新、不快取的 session 登入並讀角色（未存檔的站台不能進共用快取）。 */
export async function verifyLoginWith(secretKey: string, cred: LoginCheck): Promise<{ role: string }> {
  const session = new DcsnSession({
    siteId: 'verify-' + Math.random().toString(36).slice(2),
    backendUrl: cred.backendUrl,
    username: cred.username,
    passwordEnc: encryptSecret(cred.password, secretKey),
  }, secretKey)
  const res = await session.call('GET', '/dcsn/get_login_user')
  const role = (res.json as { role?: unknown } | null)?.role
  if (res.status !== 200 || typeof role !== 'string') throw new Error('LOGIN_FAILED')
  return { role }
}

export function toSiteView(doc: SiteDoc, now: Date = new Date()): SiteView {
  return {
    id: doc.id, key: doc.key, name: doc.name, env: doc.env, backendUrl: doc.backendUrl, username: doc.username,
    open: isSiteOpen(doc, now),
    writable: canWrite(doc, now),
    enabledUntil: doc.enabledUntil ? doc.enabledUntil.toISOString() : null,
    createdBy: { sub: doc.createdBy.sub, name: doc.createdBy.name },
    updatedAt: doc.updatedAt.toISOString(),
  }
}

export function siteCredentials(doc: SiteDoc): SiteCredentials {
  return { siteId: doc.id, backendUrl: doc.backendUrl, username: doc.username, passwordEnc: doc.passwordEnc }
}

// ---- 輸入解析 ----

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

function checkFields(o: { name?: string, env?: unknown, username?: string, password?: string }) {
  if (o.name !== undefined && (!o.name || o.name.length > 80)) throw bad('名稱必填，且不超過 80 字')
  if (o.env !== undefined && o.env !== 'test' && o.env !== 'prod') throw bad('環境必須是 test 或 prod')
  if (o.username !== undefined && !o.username) throw bad('請輸入專用帳號')
  if (o.password !== undefined && !o.password) throw bad('請輸入專用帳號的密碼')
}

export function parseDcsnCreateBody(body: unknown): SiteCreateInput {
  if (!isObj(body)) throw bad('請求內容不正確')
  const out = {
    key: str(body.key), name: str(body.name), env: body.env as DcsnEnv, backendUrl: str(body.backendUrl),
    username: str(body.username), password: typeof body.password === 'string' ? body.password : '',
  }
  if (!KEY_RE.test(out.key)) throw bad('站台代號只能用小寫英數與 -，2–40 字')
  checkFields(out)
  if (!out.backendUrl) throw bad('請輸入後端網址')
  return out
}

export function parseDcsnPatchBody(body: unknown): SitePatchInput {
  if (!isObj(body)) throw bad('請求內容不正確')
  const out: SitePatchInput = {}
  for (const f of ['name', 'backendUrl', 'username'] as const) if (body[f] !== undefined) out[f] = str(body[f])
  if (body.env !== undefined) out.env = body.env as DcsnEnv
  if (body.password !== undefined) out.password = typeof body.password === 'string' ? body.password : ''
  checkFields(out)
  if (out.backendUrl === '') throw bad('請輸入後端網址')
  if (Object.keys(out).length === 0) throw bad('沒有可更新的欄位')
  return out
}

export function parseDcsnHours(body: unknown): OpenHours {
  const h = isObj(body) ? body.hours : undefined
  return assertHours(h)
}

function assertHours(h: unknown): OpenHours {
  if (!(OPEN_HOURS as readonly unknown[]).includes(h)) throw bad('開啟時數只能是 1、4、8 小時、1 天（24）或 7 天（168）')
  return h as OpenHours
}

// ---- 共用 ----

const errorCodeOf = (e: unknown): string => {
  const m = (e as { statusMessage?: unknown } | null)?.statusMessage
  return typeof m === 'string' && m ? m : 'unknown'
}

/** 操作前先確認操作紀錄可寫；不行就 503，且不執行操作。 */
export async function assertDcsnAuditReady(d: Pick<SitesDeps, 'ensureAuditStore'>): Promise<void> {
  try {
    await d.ensureAuditStore()
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'audit_unavailable', message: '操作紀錄暫時無法寫入，請稍後再試' })
  }
}

async function audited<T>(d: SitesDeps, base: Pick<AuditInput, 'action' | 'target'>, run: () => Promise<{ result: T, changes?: AuditInput['changes'] }>): Promise<T> {
  const common = { actor: d.actor, module: 'dcsn', ip: d.ip }
  await assertDcsnAuditReady(d)
  let out: Awaited<ReturnType<typeof run>>
  try {
    out = await run()
  } catch (e) {
    await d.audit({ ...common, ...base, result: 'error', errorCode: errorCodeOf(e) })
    throw e
  }
  await d.audit({ ...common, ...base, result: 'ok', ...(out.changes ? { changes: out.changes } : {}) })
  return out.result
}

/** 網址正規化成 origin，並確認是公開網址。 */
async function publicOrigin(raw: string): Promise<string> {
  let url: URL
  try {
    url = await assertPublicUrl(raw)
  } catch {
    throw bad(URL_MSG)
  }
  return url.origin
}

/** 登入專用帳號並確認是管理員；任何登入層的錯誤都統一成同一句，不外洩細節。 */
async function checkAdminLogin(d: SitesDeps, cred: LoginCheck): Promise<void> {
  let role: string
  try {
    role = (await d.verifyLogin(cred)).role
  } catch (e) {
    // 兩步驟驗證與鎖帳號要分開講，否則 PM 會一直重試帳密，反而把帳號鎖住
    if (e instanceof DcsnAuthError && e.code === 'TWO_FACTOR_REQUIRED') throw bad('站台後台開了兩步驟驗證，專用帳號無法登入')
    if (e instanceof DcsnAuthError && e.code === 'ACCOUNT_LOCKED') throw bad('專用帳號已被後台鎖定，請稍後再試')
    throw bad('專用帳號登入失敗')
  }
  if (!(DCSN_ADMIN_ROLES as readonly string[]).includes(role)) throw bad('專用帳號不是管理員')
}

async function mustFind(d: SitesDeps, id: string): Promise<SiteDoc> {
  const doc = await d.repo.findById(id)
  if (!doc) throw createError({ statusCode: 404, statusMessage: 'not_found', message: '找不到這個站台' })
  return doc
}

// ---- 操作 ----

export async function listDcsnSites(d: Pick<SitesDeps, 'repo'>): Promise<SiteView[]> {
  return (await d.repo.list()).map(s => toSiteView(s))
}

export async function getDcsnSite(d: Pick<SitesDeps, 'repo'>, id: string): Promise<SiteView> {
  return toSiteView(await mustFind(d as SitesDeps, id))
}

export function createDcsnSite(d: SitesDeps, input: SiteCreateInput): Promise<SiteView> {
  return audited(d, { action: 'dcsn.site.create', target: String(input?.key ?? '').slice(0, 80) }, async () => {
    const v = parseDcsnCreateBody(input)
    const backendUrl = await publicOrigin(v.backendUrl)
    if (await d.repo.findByKey(v.key)) throw createError({ statusCode: 409, statusMessage: 'conflict', message: '這個站台代號已經有人用了' })
    await checkAdminLogin(d, { backendUrl, username: v.username, password: v.password })
    const doc = await d.repo.insert({
      key: v.key, name: v.name, env: v.env, backendUrl, username: v.username,
      passwordEnc: encryptSecret(v.password, d.key), enabledUntil: null, createdBy: { ...d.actor },
    })
    return { result: toSiteView(doc), changes: { key: [null, doc.key], name: [null, doc.name], env: [null, doc.env], backendUrl: [null, doc.backendUrl], username: [null, doc.username] } }
  })
}

export async function updateDcsnSite(d: SitesDeps, id: string, patch: SitePatchInput): Promise<SiteView> {
  const before = await mustFind(d, id)
  return audited(d, { action: 'dcsn.site.update', target: before.key }, async () => {
    const v = parseDcsnPatchBody(patch)
    const next: Partial<SiteInsert> = {}
    if (v.name !== undefined) next.name = v.name
    if (v.env !== undefined) next.env = v.env
    const backendUrl = v.backendUrl !== undefined ? await publicOrigin(v.backendUrl) : before.backendUrl
    const credChanged = v.password !== undefined
      || (v.username !== undefined && v.username !== before.username)
      || backendUrl !== before.backendUrl
    if (credChanged) {
      const username = v.username ?? before.username
      const password = v.password ?? decryptSecret(before.passwordEnc, d.key)
      await checkAdminLogin(d, { backendUrl, username, password })
      next.backendUrl = backendUrl
      next.username = username
      if (v.password !== undefined) next.passwordEnc = encryptSecret(v.password, d.key)
    }
    const after = await d.repo.update(id, next)
    if (!after) throw createError({ statusCode: 404, statusMessage: 'not_found', message: '找不到這個站台' })
    if (credChanged) dropDcsnSession(id)
    const changes = diffChanges(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>, ['name', 'env', 'backendUrl', 'username'])
    // 只記「密碼有換」這件事，不記任何值（欄位名不含 password，免得被當機密欄位濾掉）
    if (v.password !== undefined) changes.credentialUpdated = [false, true]
    return { result: toSiteView(after), changes }
  })
}

export async function openDcsnSite(d: SitesDeps, id: string, hours: OpenHours): Promise<SiteView> {
  const h = assertHours(hours)
  const before = await mustFind(d, id)
  return audited(d, { action: 'dcsn.site.open', target: before.key }, async () => {
    const enabledUntil = new Date(Date.now() + h * 3600_000)
    const after = await d.repo.update(id, { enabledUntil })
    if (!after) throw createError({ statusCode: 404, statusMessage: 'not_found', message: '找不到這個站台' })
    return { result: toSiteView(after), changes: { enabledUntil: [before.enabledUntil?.toISOString() ?? null, enabledUntil.toISOString()] } }
  })
}

export async function closeDcsnSite(d: SitesDeps, id: string): Promise<SiteView> {
  const before = await mustFind(d, id)
  return audited(d, { action: 'dcsn.site.close', target: before.key }, async () => {
    const after = await d.repo.update(id, { enabledUntil: null })
    if (!after) throw createError({ statusCode: 404, statusMessage: 'not_found', message: '找不到這個站台' })
    return { result: toSiteView(after), changes: { enabledUntil: [before.enabledUntil?.toISOString() ?? null, null] } }
  })
}

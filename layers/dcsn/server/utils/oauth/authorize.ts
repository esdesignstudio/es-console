// 授權頁、同意頁、「連線」頁的純邏輯（/oauth/authorize 與 /api/dcsn/oauth、/api/dcsn/connections 都用它）。
import { randomBytes } from 'node:crypto'
import { createError } from 'h3'
import type { AuditInput } from '../../../../../server/utils/audit'
import type { AdminConnectionView, ConnectionView, ConsentRequestView } from '../../../shared/types'
import { isAllowedRedirectUri } from './clients'
import { createAuthCode, newGrantId, siblingGrants, type OauthRepo, type TokenDoc } from './token'

export const REQUEST_TTL_MS = 10 * 60_000

/** 寫操作紀錄用的依賴；actor 由呼叫端傳入的使用者決定。 */
export interface AuthzAudit {
  audit: (input: AuditInput) => Promise<void>
  /** 寫入前確認操作紀錄的資料庫可用；不可用就丟錯（操作不得執行）。 */
  ensureAuditStore: () => Promise<void>
  ip: string
}

export interface AuthzUser { sub: string, name: string }

export type AuthorizeQuery = Record<string, unknown>

/** 不能轉址的錯誤（client_id 或 redirect_uri 有問題）：400，由路由畫成錯誤頁。 */
const noRedirect = (message: string) => createError({ statusCode: 400, statusMessage: 'bad_request', message })
const notFound = () => createError({ statusCode: 404, statusMessage: 'not_found', message: '找不到這筆授權請求，可能已過期或已處理過' })

/** 只收單一字串值；重複參數（陣列）或其他型別當作沒有。 */
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

/** 在原有 query 上加參數（URL + searchParams 處理編碼）。 */
function withParams(base: string, params: Record<string, string | undefined>): string {
  const u = new URL(base)
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') u.searchParams.set(k, v)
  return u.toString()
}

export async function startAuthorize(repo: Pick<OauthRepo, 'clients' | 'requests'>, query: AuthorizeQuery, now: Date, origin: string): Promise<{ redirect: string }> {
  const clientId = str(query.client_id)
  const client = clientId ? await repo.clients.findByClientId(clientId) : null
  if (!client) throw noRedirect('找不到這個用戶端，請回到 AI 工具重新連線')
  let redirectUri = str(query.redirect_uri)
  if (redirectUri === undefined && query.redirect_uri === undefined && client.redirectUris.length === 1) redirectUri = client.redirectUris[0]
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) throw noRedirect('回呼網址和註冊的不一致，請回到 AI 工具重新連線')
  // 註冊時已驗過，這裡再驗一次：白名單上線前註冊的用戶端、或白名單之後收緊，都不會把授權碼送到白名單外
  if (!isAllowedRedirectUri(redirectUri)) throw noRedirect('這個用戶端的回呼網址不在允許的主機清單內，無法授權。請回到 AI 工具重新連線')

  const state = str(query.state)
  if (query.state !== undefined && (state === undefined || state.length > 1000)) return { redirect: withParams(redirectUri, { error: 'invalid_request' }) }
  const fail = (error: string) => ({ redirect: withParams(redirectUri!, { error, state }) })
  const challenge = str(query.code_challenge)
  if (str(query.response_type) !== 'code') return fail('invalid_request')
  if (str(query.code_challenge_method) !== 'S256') return fail('invalid_request')
  // S256 的 challenge 是 sha256 的 base64url，固定 43 字。
  if (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return fail('invalid_request')
  const resource = str(query.resource)
  if (query.resource !== undefined && (resource === undefined || (resource !== '' && resource !== `${origin}/mcp`))) return fail('invalid_target')

  const requestId = randomBytes(24).toString('base64url')
  await repo.requests.insert({
    requestId, clientId: client.clientId, redirectUri, state: state ?? '', codeChallenge: challenge,
    resource: resource ?? '', expiresAt: new Date(now.getTime() + REQUEST_TTL_MS),
  })
  return { redirect: `/dcsn/connect?req=${encodeURIComponent(requestId)}` }
}

/** 同意頁要顯示的資料；不含 code_challenge 等細節。 */
export async function getRequestView(repo: Pick<OauthRepo, 'clients' | 'requests' | 'tokens'>, id: string, user: AuthzUser, now: Date): Promise<ConsentRequestView> {
  const req = await repo.requests.find(id, now)
  if (!req) throw notFound()
  const client = await repo.clients.findByClientId(req.clientId)
  const replaceCount = (await siblingGrants(repo, user.sub, req.redirectUri, null, now)).length
  return { clientName: client?.clientName ?? '未知的用戶端', name: user.name, expiresAt: req.expiresAt.toISOString(), redirectHost: new URL(req.redirectUri).hostname, replaceCount }
}

async function assertAuditReady(a: Pick<AuthzAudit, 'ensureAuditStore'>): Promise<void> {
  try {
    await a.ensureAuditStore()
  } catch {
    throw createError({ statusCode: 503, statusMessage: 'audit_unavailable', message: '操作紀錄暫時無法寫入，請稍後再試' })
  }
}

/** 按下允許或拒絕。請求一次性（取走即刪），在這時才綁定到目前登入的使用者。 */
export async function consent(repo: OauthRepo, user: AuthzUser, input: { req: string, approve: boolean }, now: Date, a: AuthzAudit): Promise<{ redirectTo: string }> {
  if (input.approve) await assertAuditReady(a)
  const req = await repo.requests.take(input.req, now)
  if (!req) throw notFound()
  if (!input.approve) return { redirectTo: withParams(req.redirectUri, { error: 'access_denied', state: req.state }) }
  const client = await repo.clients.findByClientId(req.clientId)
  const code = await createAuthCode(repo, {
    clientId: req.clientId, redirectUri: req.redirectUri, codeChallenge: req.codeChallenge,
    ...(req.resource ? { resource: req.resource } : {}), sub: user.sub, name: user.name, grantId: newGrantId(), now,
  })
  await a.audit({ actor: { sub: user.sub, name: user.name }, module: 'dcsn', action: 'dcsn.oauth.connect', target: (client?.clientName ?? req.clientId).slice(0, 80), result: 'ok', ip: a.ip })
  return { redirectTo: withParams(req.redirectUri, { code, state: req.state }) }
}

export type { ConnectionView }

interface GrantGroup { grantId: string, clientId: string, sub: string, name: string, created: Date, used: Date | null, expires: Date | null, live: boolean }

/** 依 grantId 分組：createdAt 取最早、lastUsedAt 取最晚；只要還有一個沒過期的 token 就算有效。 */
async function groupConnections(repo: OauthRepo, tokens: TokenDoc[], now: Date): Promise<(ConnectionView & { sub: string, userName: string })[]> {
  const groups = new Map<string, GrantGroup>()
  for (const t of tokens) {
    const g = groups.get(t.grantId) ?? { grantId: t.grantId, clientId: t.clientId, sub: t.sub, name: t.name, created: t.createdAt, used: null, expires: t.grantExpiresAt, live: false }
    if (t.createdAt < g.created) g.created = t.createdAt
    if (t.lastUsedAt && (!g.used || t.lastUsedAt > g.used)) g.used = t.lastUsedAt
    if (t.grantExpiresAt && (!g.expires || t.grantExpiresAt < g.expires)) g.expires = t.grantExpiresAt
    if (t.expiresAt > now) g.live = true
    groups.set(t.grantId, g)
  }
  const out: (ConnectionView & { sub: string, userName: string })[] = []
  for (const g of groups.values()) {
    if (!g.live) continue
    const client = await repo.clients.findByClientId(g.clientId)
    out.push({
      grantId: g.grantId, clientName: client?.clientName ?? '未知的用戶端', createdAt: g.created.toISOString(),
      lastUsedAt: g.used?.toISOString() ?? null, expiresAt: g.expires?.toISOString() ?? null, sub: g.sub, userName: g.name,
    })
  }
  return out.sort((x, y) => y.createdAt.localeCompare(x.createdAt))
}

/** 本人還有效的連線：未撤銷、且還有沒過期的 token，依 grantId 分組。 */
export async function listConnections(repo: OauthRepo, sub: string, now: Date): Promise<ConnectionView[]> {
  return (await groupConnections(repo, await repo.tokens.listBySub(sub), now)).map(({ sub: _s, userName: _u, ...view }) => view)
}

/** admin：所有人還有效的連線。權限由呼叫端（API 路由）檢查。 */
export async function listAllConnections(repo: OauthRepo, now: Date): Promise<AdminConnectionView[]> {
  return groupConnections(repo, await repo.tokens.listLive(now), now)
}

/** 撤銷整組連線；不是本人的（或不存在）一律 404。 */
export async function revokeConnection(repo: OauthRepo, user: AuthzUser, grantId: string, now: Date, a: AuthzAudit): Promise<void> {
  await assertAuditReady(a)
  const mine = (await repo.tokens.listBySub(user.sub)).find(t => t.grantId === grantId)
  if (!mine) throw createError({ statusCode: 404, statusMessage: 'not_found', message: '找不到這個連線' })
  const client = await repo.clients.findByClientId(mine.clientId)
  await repo.tokens.revokeGrant(grantId, now)
  await a.audit({ actor: { sub: user.sub, name: user.name }, module: 'dcsn', action: 'dcsn.oauth.revoke', target: (client?.clientName ?? mine.clientId).slice(0, 80), result: 'ok', ip: a.ip })
}

/**
 * admin：撤銷任何人的連線（整條 grant 的 access 與 refresh）。權限由呼叫端（API 路由）檢查。
 * 不存在或已撤銷 → 404。操作紀錄記「誰撤銷了誰的哪個用戶端」，不含 token。
 */
export async function revokeAnyConnection(repo: OauthRepo, admin: AuthzUser, grantId: string, now: Date, a: AuthzAudit): Promise<void> {
  await assertAuditReady(a)
  const owner = (await repo.tokens.listLiveByGrant(String(grantId)))[0]
  if (!owner) throw createError({ statusCode: 404, statusMessage: 'not_found', message: '找不到這個連線，可能已經撤銷' })
  const client = await repo.clients.findByClientId(owner.clientId)
  await repo.tokens.revokeGrant(owner.grantId, now)
  await a.audit({
    actor: { sub: admin.sub, name: admin.name }, module: 'dcsn', action: 'dcsn.oauth.admin_revoke',
    target: `${owner.name || owner.sub}／${client?.clientName ?? owner.clientId}`.slice(0, 80), result: 'ok', ip: a.ip,
  })
}

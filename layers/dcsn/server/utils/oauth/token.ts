// /oauth/token 的純邏輯：授權碼換 token、refresh 換發（輪替與重用偵測）。
// 授權碼與 token 在 DB 只存 sha256 雜湊；任何明文都不進 log 或錯誤訊息。
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { hashToken, newOpaqueToken } from '../secret'
import type { ClientRepo } from './clients'

export const ACCESS_TTL_S = 3600
export const REFRESH_TTL_MS = 30 * 24 * 3600_000
export const CODE_TTL_MS = 10 * 60_000
/**
 * 一次同意（grant）的絕對壽命：從第一次用授權碼換到 token 起算 90 天（授權碼只活 10 分鐘，等同從授權起算）。
 * refresh 換發不延長；到期後 refresh 一律 invalid_grant，要回公司網路重新授權。
 * 這樣離職或停用的 PM 就算還留著連接器，最多 90 天也會斷（另外 admin 可在「連線 › 所有人」立即撤銷）。
 */
export const GRANT_MAX_AGE_MS = 90 * 24 * 3600_000

export interface CodeDoc {
  id: string
  codeHash: string
  clientId: string
  redirectUri: string
  codeChallenge: string
  resource?: string
  sub: string
  name: string
  grantId: string
  expiresAt: Date
  usedAt: Date | null
}

export interface TokenDoc {
  id: string
  hash: string
  kind: 'access' | 'refresh'
  grantId: string
  clientId: string
  sub: string
  name: string
  expiresAt: Date
  /** 整條連線（grant）的到期時間，同一個 grantId 的 token 都一樣；token 本身的 expiresAt 不會超過它。舊資料可能沒有（null）。 */
  grantExpiresAt: Date | null
  rotatedAt: Date | null
  revokedAt: Date | null
  lastUsedAt: Date | null
  createdAt: Date
}

/** 授權請求：/oauth/authorize 收到後暫存，使用者按下同意或拒絕前有效。 */
export interface RequestDoc {
  id: string
  requestId: string
  clientId: string
  redirectUri: string
  state: string
  codeChallenge: string
  resource: string
  expiresAt: Date
}

export interface RequestRepo {
  insert(doc: Omit<RequestDoc, 'id'>): Promise<RequestDoc>
  /** 只讀：未過期才回傳。 */
  find(requestId: string, now: Date): Promise<RequestDoc | null>
  /** 原子取走（讀出並刪除）：未過期才回傳，同一筆並行只有一次拿得到。 */
  take(requestId: string, now: Date): Promise<RequestDoc | null>
}

export interface CodeRepo {
  insert(doc: Omit<CodeDoc, 'id' | 'usedAt'>): Promise<CodeDoc>
  /** 原子取走：只有「未用過且未過期」的碼會被標記 usedAt 並回傳；其他情況回 null。 */
  consume(codeHash: string, now: Date): Promise<CodeDoc | null>
}

export interface TokenRepo {
  insert(doc: Omit<TokenDoc, 'id' | 'createdAt' | 'rotatedAt' | 'revokedAt' | 'lastUsedAt' | 'grantExpiresAt'> & { grantExpiresAt: Date }): Promise<TokenDoc>
  findByHash(hash: string): Promise<TokenDoc | null>
  /** 原子輪替：只有尚未輪替、未撤銷、未過期的 refresh token 會被標記 rotatedAt 並回傳；已輪替過回 null。 */
  markRotated(hash: string, now: Date): Promise<TokenDoc | null>
  /** 撤銷同一次同意（grantId）底下尚未撤銷的所有 token。 */
  revokeGrant(grantId: string, now: Date): Promise<void>
  touch(hash: string, now: Date): Promise<void>
  /** 某人名下尚未撤銷的 token（含已過期的，由呼叫端判斷）。 */
  listBySub(sub: string): Promise<TokenDoc[]>
  /** 所有人尚未撤銷、還沒過期的 token（admin「連線 › 所有人」用）。 */
  listLive(now: Date): Promise<TokenDoc[]>
  /** 某個 grant 底下尚未撤銷的 token。 */
  listLiveByGrant(grantId: string): Promise<TokenDoc[]>
}

export interface OauthRepo { clients: ClientRepo, requests: RequestRepo, codes: CodeRepo, tokens: TokenRepo }

export interface TokenResponse {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
}

export interface OAuthError { error: string, error_description?: string }

export type TokenForm = Record<string, string | undefined>

const err = (error: string, error_description: string): OAuthError => ({ error, error_description })

/** Task 7 的同意頁用：建立授權碼，回傳明文（只此一次）；DB 只存雜湊。 */
export async function createAuthCode(repo: Pick<OauthRepo, 'codes'>, input: {
  clientId: string
  redirectUri: string
  codeChallenge: string
  resource?: string
  sub: string
  name: string
  grantId: string
  now: Date
}): Promise<string> {
  const code = newOpaqueToken('dcode')
  await repo.codes.insert({
    codeHash: hashToken(code),
    clientId: input.clientId,
    redirectUri: input.redirectUri,
    codeChallenge: input.codeChallenge,
    ...(input.resource ? { resource: input.resource } : {}),
    sub: input.sub,
    name: input.name,
    grantId: input.grantId,
    expiresAt: new Date(input.now.getTime() + CODE_TTL_MS),
  })
  return code
}

export const newGrantId = () => randomUUID()

/** PKCE S256：base64url(sha256(verifier)) 要等於 challenge。 */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false
  const a = Buffer.from(createHash('sha256').update(verifier).digest('base64url'))
  const b = Buffer.from(challenge)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * 同一個人、同一個回呼網址、還有效的其他連線（2026-12-15 Les 決定：重新連線時自動取代舊的）。
 * claude.ai 每次重新連線都會註冊新的 clientId，只能用「同一人＋同一個回呼網址」認出是同一個連接器；
 * 回呼網址不同的（例如本機的 MCP 用戶端）不算，不會被誤撤。
 */
export async function siblingGrants(repo: Pick<OauthRepo, 'clients' | 'tokens'>, sub: string, redirectUri: string, exceptGrantId: string | null, now: Date): Promise<{ grantId: string, clientName: string }[]> {
  const live = new Map<string, string>()
  for (const t of await repo.tokens.listBySub(sub)) {
    if (t.grantId === exceptGrantId || t.revokedAt || t.expiresAt <= now) continue
    live.set(t.grantId, t.clientId)
  }
  const out: { grantId: string, clientName: string }[] = []
  for (const [grantId, clientId] of live) {
    const client = await repo.clients.findByClientId(clientId)
    if (client?.redirectUris.includes(redirectUri)) out.push({ grantId, clientName: client.clientName })
  }
  return out
}

/** 新連線取代舊連線時的通知（路由用它寫操作紀錄）；丟錯就不撤銷那一條。 */
export type OnReplaced = (r: { grantId: string, sub: string, name: string, clientName: string }) => Promise<void>

type GrantBase = { grantId: string, clientId: string, sub: string, name: string, grantExpiresAt: Date }

async function issue(repo: OauthRepo, base: GrantBase, now: Date): Promise<TokenResponse> {
  const access = newOpaqueToken('dat')
  const refresh = newOpaqueToken('drt')
  const cap = base.grantExpiresAt.getTime()
  const accessExp = Math.min(now.getTime() + ACCESS_TTL_S * 1000, cap)
  await repo.tokens.insert({ ...base, hash: hashToken(access), kind: 'access', expiresAt: new Date(accessExp) })
  await repo.tokens.insert({ ...base, hash: hashToken(refresh), kind: 'refresh', expiresAt: new Date(Math.min(now.getTime() + REFRESH_TTL_MS, cap)) })
  return { access_token: access, token_type: 'Bearer', expires_in: Math.max(1, Math.floor((accessExp - now.getTime()) / 1000)), refresh_token: refresh }
}

/** 舊 token 沒記 grant 到期日時，保守地從這個 token 的建立時間起算。 */
const grantExpiryOf = (t: TokenDoc): Date => t.grantExpiresAt ?? new Date(t.createdAt.getTime() + GRANT_MAX_AGE_MS)

async function fromCode(repo: OauthRepo, form: TokenForm, now: Date, origin: string, onReplaced?: OnReplaced): Promise<TokenResponse | OAuthError> {
  const { code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier, resource } = form
  if (!code || !clientId || !redirectUri || !verifier) return err('invalid_request', '缺少必要參數')
  if (!(await repo.clients.findByClientId(clientId))) return { error: 'invalid_client', error_description: '未知的用戶端' }
  // 先原子取走（同一個碼並行兩次只有一次拿得到），之後任何驗證失敗碼都已作廢。
  const doc = await repo.codes.consume(hashToken(code), now)
  const bad = err('invalid_grant', '授權碼無效、已過期或已使用')
  if (!doc) return bad
  if (doc.clientId !== clientId || doc.redirectUri !== redirectUri) return bad
  if (!pkceMatches(verifier, doc.codeChallenge)) return bad
  if (resource !== undefined && resource !== '' && (resource !== `${origin}/mcp` || (doc.resource && doc.resource !== resource))) {
    return err('invalid_target', 'resource 不正確')
  }
  const out = await issue(repo, { grantId: doc.grantId, clientId: doc.clientId, sub: doc.sub, name: doc.name, grantExpiresAt: new Date(now.getTime() + GRANT_MAX_AGE_MS) }, now)
  // 新連線確定建立後才撤銷舊的：新的授權半路失敗時，舊連線還在
  for (const old of await siblingGrants(repo, doc.sub, doc.redirectUri, doc.grantId, now)) {
    try {
      if (onReplaced) await onReplaced({ grantId: old.grantId, sub: doc.sub, name: doc.name, clientName: old.clientName })
    } catch {
      continue // 操作紀錄寫不進去就不撤銷（留著舊連線無害），也不影響這次發 token
    }
    await repo.tokens.revokeGrant(old.grantId, now)
  }
  return out
}

async function fromRefresh(repo: OauthRepo, form: TokenForm, now: Date): Promise<TokenResponse | OAuthError> {
  const { refresh_token: raw, client_id: clientId } = form
  if (!raw || !clientId) return err('invalid_request', '缺少必要參數')
  const bad = err('invalid_grant', 'refresh token 無效或已過期')
  const hash = hashToken(raw)
  const cur = await repo.tokens.findByHash(hash)
  if (!cur || cur.kind !== 'refresh' || cur.clientId !== clientId) return bad
  if (cur.revokedAt || cur.expiresAt <= now) return bad
  const grantExpiresAt = grantExpiryOf(cur)
  if (grantExpiresAt <= now) return err('invalid_grant', '這個連線已超過 90 天，請重新授權')
  const taken = await repo.tokens.markRotated(hash, now)
  if (!taken) {
    // 已輪替過（或剛被撤銷）的 refresh token 又被拿來用：可能外洩，整條連線撤銷。
    await repo.tokens.revokeGrant(cur.grantId, now)
    return bad
  }
  const out = await issue(repo, { grantId: cur.grantId, clientId: cur.clientId, sub: cur.sub, name: cur.name, grantExpiresAt }, now)
  // 並行的重用偵測可能在我們寫入新 token 的空檔撤銷整條連線，漏掉剛發的 token。
  // 寫完後重讀舊 refresh token：若已被撤銷，就把這次發的也撤銷並拒絕。
  const after = await repo.tokens.findByHash(hash)
  if (!after || after.revokedAt) {
    await repo.tokens.revokeGrant(cur.grantId, now)
    return bad
  }
  return out
}

/** 處理 `/oauth/token`。`origin` 用來檢查 `resource`（要等於 `origin/mcp`）。 */
export async function exchangeToken(repo: OauthRepo, form: TokenForm, now: Date, origin: string, onReplaced?: OnReplaced): Promise<TokenResponse | OAuthError> {
  if (form.grant_type === 'authorization_code') return fromCode(repo, form, now, origin, onReplaced)
  if (form.grant_type === 'refresh_token') return fromRefresh(repo, form, now)
  return err('unsupported_grant_type', '只支援 authorization_code 與 refresh_token')
}

/** RFC 6749：invalid_client 回 401，其餘 400。 */
export const oauthErrorStatus = (e: OAuthError) => (e.error === 'invalid_client' ? 401 : 400)

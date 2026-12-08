// /oauth/token 的純邏輯：授權碼換 token、refresh 換發（輪替與重用偵測）。
// 授權碼與 token 在 DB 只存 sha256 雜湊；任何明文都不進 log 或錯誤訊息。
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { hashToken, newOpaqueToken } from '../secret'
import type { ClientRepo } from './clients'

export const ACCESS_TTL_S = 3600
export const REFRESH_TTL_MS = 30 * 24 * 3600_000
export const CODE_TTL_MS = 10 * 60_000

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
  insert(doc: Omit<TokenDoc, 'id' | 'createdAt' | 'rotatedAt' | 'revokedAt' | 'lastUsedAt'>): Promise<TokenDoc>
  findByHash(hash: string): Promise<TokenDoc | null>
  /** 原子輪替：只有尚未輪替、未撤銷、未過期的 refresh token 會被標記 rotatedAt 並回傳；已輪替過回 null。 */
  markRotated(hash: string, now: Date): Promise<TokenDoc | null>
  /** 撤銷同一次同意（grantId）底下尚未撤銷的所有 token。 */
  revokeGrant(grantId: string, now: Date): Promise<void>
  touch(hash: string, now: Date): Promise<void>
  /** 某人名下尚未撤銷的 token（含已過期的，由呼叫端判斷）。 */
  listBySub(sub: string): Promise<TokenDoc[]>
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

async function issue(repo: OauthRepo, base: { grantId: string, clientId: string, sub: string, name: string }, now: Date): Promise<TokenResponse> {
  const access = newOpaqueToken('dat')
  const refresh = newOpaqueToken('drt')
  await repo.tokens.insert({ ...base, hash: hashToken(access), kind: 'access', expiresAt: new Date(now.getTime() + ACCESS_TTL_S * 1000) })
  await repo.tokens.insert({ ...base, hash: hashToken(refresh), kind: 'refresh', expiresAt: new Date(now.getTime() + REFRESH_TTL_MS) })
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_S, refresh_token: refresh }
}

async function fromCode(repo: OauthRepo, form: TokenForm, now: Date, origin: string): Promise<TokenResponse | OAuthError> {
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
  return issue(repo, { grantId: doc.grantId, clientId: doc.clientId, sub: doc.sub, name: doc.name }, now)
}

async function fromRefresh(repo: OauthRepo, form: TokenForm, now: Date): Promise<TokenResponse | OAuthError> {
  const { refresh_token: raw, client_id: clientId } = form
  if (!raw || !clientId) return err('invalid_request', '缺少必要參數')
  const bad = err('invalid_grant', 'refresh token 無效或已過期')
  const hash = hashToken(raw)
  const cur = await repo.tokens.findByHash(hash)
  if (!cur || cur.kind !== 'refresh' || cur.clientId !== clientId) return bad
  if (cur.revokedAt || cur.expiresAt <= now) return bad
  const taken = await repo.tokens.markRotated(hash, now)
  if (!taken) {
    // 已輪替過（或剛被撤銷）的 refresh token 又被拿來用：可能外洩，整條連線撤銷。
    await repo.tokens.revokeGrant(cur.grantId, now)
    return bad
  }
  const out = await issue(repo, { grantId: cur.grantId, clientId: cur.clientId, sub: cur.sub, name: cur.name }, now)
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
export async function exchangeToken(repo: OauthRepo, form: TokenForm, now: Date, origin: string): Promise<TokenResponse | OAuthError> {
  if (form.grant_type === 'authorization_code') return fromCode(repo, form, now, origin)
  if (form.grant_type === 'refresh_token') return fromRefresh(repo, form, now)
  return err('unsupported_grant_type', '只支援 authorization_code 與 refresh_token')
}

/** RFC 6749：invalid_client 回 401，其餘 400。 */
export const oauthErrorStatus = (e: OAuthError) => (e.error === 'invalid_client' ? 401 : 400)

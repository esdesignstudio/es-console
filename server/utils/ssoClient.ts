// 「使用 StudioCore 登入」的 client 端：設定、PKCE、簽章的 state cookie、token／userinfo 交換。
// 不 import h3：Nitro 路由與 Vitest 都直接呼叫這些函式。不記錄 token、授權碼或密鑰。
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** state／code_verifier 放在這個簽章過的短命 cookie 裡。 */
export const SSO_STATE_COOKIE = 'es_console_sso'
export const SSO_STATE_TTL_S = 600
export const SSO_FETCH_TIMEOUT_MS = 10_000

export const PROVIDER_AUTHORIZE_PATH = '/sso/authorize'
export const PROVIDER_TOKEN_PATH = '/api/sso/token'
export const PROVIDER_USERINFO_PATH = '/api/sso/userinfo'

export interface SsoClientConfig {
  /** StudioCore 的對外網址，結尾沒有斜線。 */
  issuer: string
  clientId: string
  clientSecret: string
}

export function ssoConfigOf(raw: { ssoIssuer?: unknown; ssoClientId?: unknown; ssoClientSecret?: unknown }): SsoClientConfig {
  return {
    issuer: normalizeIssuer(raw.ssoIssuer),
    clientId: typeof raw.ssoClientId === 'string' ? raw.ssoClientId.trim() : '',
    clientSecret: typeof raw.ssoClientSecret === 'string' ? raw.ssoClientSecret : '',
  }
}

/** `NUXT_*` 環境變數都是字串，所以 `'false'` 必須算 false。 */
export function truthy(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return value.trim().toLowerCase() === 'true'
  return false
}

/** http(s) 絕對網址，去掉結尾斜線；不合格回空字串。 */
export function normalizeIssuer(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return ''
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return ''
  }
  if (!/^https?:$/.test(url.protocol)) return ''
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export function ssoReady(config: SsoClientConfig): boolean {
  return config.issuer !== '' && config.clientId !== '' && config.clientSecret !== ''
}

export const providerUrl = (config: SsoClientConfig, path: string) => `${config.issuer}${path}`

/** 我們的 callback 網址；必須和 StudioCore 登記的 redirectUris 完全一樣。 */
export function redirectUriOf(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/auth/sso/callback`
}

export interface PkcePair {
  verifier: string
  challenge: string
}

/** RFC 7636：43 字元的 base64url verifier + S256 challenge。 */
export function createPkcePair(): PkcePair {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

export function newState(): string {
  return randomBytes(32).toString('base64url')
}

export interface SsoStatePayload {
  /** CSRF 的 state。 */
  st: string
  /** PKCE code_verifier。 */
  cv: string
  /** 登入成功之後要去的站內路徑。 */
  rd: string
  /** 當初送出去的 redirect_uri，token 交換時要完全一樣。 */
  ru: string
}

const sign = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('base64url')

/** `<base64url(JSON)>.<HMAC-SHA256>`，用 sessionSecret 簽；客戶端改不了內容，10 分鐘後失效。 */
export function signStateCookie(payload: SsoStatePayload, secret: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(now / 1000) + SSO_STATE_TTL_S })).toString('base64url')
  return `${body}.${sign(body, secret)}`
}

export function verifyStateCookie(token: unknown, secret: string, now = Date.now()): SsoStatePayload | null {
  if (typeof token !== 'string' || !token || !secret) return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [body, sig] = parts as [string, string]
  const expected = Buffer.from(sign(body, secret))
  const given = Buffer.from(sig)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  try {
    const decoded = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown> | null
    if (!decoded || typeof decoded !== 'object') return null
    const { st, cv, rd, ru, exp } = decoded
    if (typeof exp !== 'number' || exp <= Math.floor(now / 1000)) return null
    if (typeof st !== 'string' || !st) return null
    if (typeof cv !== 'string' || !cv) return null
    if (typeof rd !== 'string' || typeof ru !== 'string') return null
    return { st, cv, rd, ru }
  } catch {
    return null
  }
}

/** 定時安全的 state 比對（長度不同時不會丟錯）。 */
export function stateMatches(expected: string, given: unknown): boolean {
  if (typeof given !== 'string') return false
  const a = Buffer.from(expected)
  const b = Buffer.from(given)
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

/** 授權網址。不送 nonce：以 userinfo 為權威來源，不驗 id_token。 */
export function authorizeUrl(
  config: SsoClientConfig,
  { state, challenge, redirectUri }: { state: string; challenge: string; redirectUri: string },
): string {
  const url = new URL(providerUrl(config, PROVIDER_AUTHORIZE_PATH))
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', config.clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('scope', 'openid profile email')
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return url.toString()
}

export interface SsoUserinfo {
  sub: string
  name: string | null
}

/** userinfo 回應 → `{ sub, name }`；name 缺了退回 preferred_username。 */
export function parseUserinfo(body: unknown): SsoUserinfo | null {
  if (!body || typeof body !== 'object') return null
  const row = body as Record<string, unknown>
  const sub = typeof row.sub === 'string' ? row.sub.trim() : ''
  if (!sub) return null
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  return { sub, name: text(row.name) ?? text(row.preferred_username) }
}

/**
 * 授權碼換 token，再讀 userinfo（伺服器對伺服器）。
 * `redirect: 'error'`：不跟著轉址，issuer 設錯也不會把 client_secret 送到別的主機。
 * client_secret 用 HTTP Basic（RFC 6749 §2.3.1）。失敗原因不含 token、授權碼。
 */
export async function exchangeCode(
  config: SsoClientConfig,
  { code, verifier, redirectUri, fetchImpl = fetch }: { code: string; verifier: string; redirectUri: string; fetchImpl?: typeof fetch },
): Promise<{ ok: true; user: SsoUserinfo } | { ok: false; reason: string }> {
  const basic = Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`).toString('base64')
  let tokenRes: Response
  try {
    tokenRes = await fetchImpl(providerUrl(config, PROVIDER_TOKEN_PATH), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(SSO_FETCH_TIMEOUT_MS),
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        authorization: `Basic ${basic}`,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: config.clientId,
        code_verifier: verifier,
      }).toString(),
    })
  } catch (error) {
    return { ok: false, reason: `token 請求失敗：${(error as Error).message}` }
  }
  if (!tokenRes.ok) return { ok: false, reason: `token 端點回應 ${tokenRes.status}` }

  let tokenBody: unknown
  try {
    tokenBody = await tokenRes.json()
  } catch {
    return { ok: false, reason: 'token 回應不是 JSON' }
  }
  const accessToken = (tokenBody as Record<string, unknown> | null)?.access_token
  if (typeof accessToken !== 'string' || !accessToken) return { ok: false, reason: 'token 回應沒有 access_token' }

  let infoRes: Response
  try {
    infoRes = await fetchImpl(providerUrl(config, PROVIDER_USERINFO_PATH), {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(SSO_FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json', authorization: `Bearer ${accessToken}` },
    })
  } catch (error) {
    return { ok: false, reason: `userinfo 請求失敗：${(error as Error).message}` }
  }
  if (!infoRes.ok) return { ok: false, reason: `userinfo 端點回應 ${infoRes.status}` }

  let infoBody: unknown
  try {
    infoBody = await infoRes.json()
  } catch {
    return { ok: false, reason: 'userinfo 回應不是 JSON' }
  }
  const user = parseUserinfo(infoBody)
  if (!user) return { ok: false, reason: 'userinfo 回應缺少 sub' }
  return { ok: true, user }
}

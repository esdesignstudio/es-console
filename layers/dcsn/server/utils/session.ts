// 臘腸狗站台的登入狀態：同站共用一組登入憑證、並行登入合併、登入失敗後 30 分鐘內不再嘗試、401 時重登一次。
// 憑證有兩種：舊版臘腸狗登入回應內容帶 token（用 Bearer 送）；新版（2026-12 起，主線 e4b411e2）只發 HttpOnly 的 admin_session cookie（用 Cookie 送）。
// 錯誤訊息一律不帶帳號、密碼或 token。
import { dcsnRequest, type DcsnBody, type DcsnResponse } from './http'
import { decryptSecret } from './secret'

export interface SiteCredentials { siteId: string; backendUrl: string; username: string; passwordEnc: string }

export type DcsnAuthErrorCode = 'LOGIN_FAILED' | 'ACCOUNT_LOCKED' | 'TWO_FACTOR_REQUIRED' | 'LOGIN_BLOCKED' | 'UNAUTHORIZED_AFTER_RELOGIN'

const MESSAGES: Record<DcsnAuthErrorCode, string> = {
  LOGIN_FAILED: '臘腸狗後台登入失敗，請檢查專用帳號的帳號密碼',
  ACCOUNT_LOCKED: '臘腸狗專用帳號已被鎖定，請稍後再試',
  TWO_FACTOR_REQUIRED: '臘腸狗後台開了兩步驟驗證，專用帳號收不到驗證碼，無法登入',
  LOGIN_BLOCKED: '臘腸狗後台登入先前失敗，30 分鐘內不再嘗試，請確認帳密後再試',
  UNAUTHORIZED_AFTER_RELOGIN: '臘腸狗後台重新登入後仍回傳未授權',
}

export class DcsnAuthError extends Error {
  code: DcsnAuthErrorCode
  constructor(code: DcsnAuthErrorCode) {
    super(MESSAGES[code])
    this.name = 'DcsnAuthError'
    this.code = code
  }
}

const BLOCK_MS = 30 * 60_000
const SESSION_COOKIE = 'admin_session'

/** 登入後拿到的憑證：舊版是 Bearer token，新版是 admin_session cookie。 */
type Credential = { kind: 'bearer'; value: string } | { kind: 'cookie'; value: string }

/** 從 Set-Cookie 取出 admin_session 的值；空值（登出用的清除 cookie）視為沒有。 */
export function sessionCookieFrom(setCookies: string[] | undefined): string | null {
  for (const line of setCookies ?? []) {
    const pair = line.split(';', 1)[0] ?? ''
    const eq = pair.indexOf('=')
    if (eq < 0 || pair.slice(0, eq).trim() !== SESSION_COOKIE) continue
    const v = pair.slice(eq + 1).trim()
    if (v) return v
  }
  return null
}

type CallOpts = { query?: Record<string, string | number | undefined>; body?: DcsnBody; timeoutMs?: number }

export class DcsnSession {
  private token: Credential | null = null
  private loginPromise: Promise<Credential> | null = null
  private blockedUntil = 0

  constructor(
    private cred: SiteCredentials,
    private key: string,
    private now: () => number = () => Date.now(),
  ) {}

  invalidate(): void {
    this.token = null
  }

  private block(code: DcsnAuthErrorCode): never {
    this.blockedUntil = this.now() + BLOCK_MS
    throw new DcsnAuthError(code)
  }

  private ensureToken(): Promise<Credential> {
    if (this.token) return Promise.resolve(this.token)
    // 封鎖期間不能開新的登入（並行請求晚一步處理 401 時也會走到這裡）
    if (this.now() < this.blockedUntil) return Promise.reject(new DcsnAuthError('LOGIN_BLOCKED'))
    // 並行的登入共用同一個 Promise
    this.loginPromise ??= this.login().finally(() => { this.loginPromise = null })
    return this.loginPromise
  }

  private async login(): Promise<Credential> {
    const password = decryptSecret(this.cred.passwordEnc, this.key)
    const res = await dcsnRequest(this.cred.backendUrl, 'POST', '/dcsn/login', {
      body: { form: { username: this.cred.username, password } },
    })
    const json = res.json as { token?: unknown; error?: unknown; requires_2fa?: unknown } | null
    if (json?.error === 'account_locked') this.block('ACCOUNT_LOCKED')
    if (res.status !== 200) this.block('LOGIN_FAILED')
    // 新版開了兩步驟驗證時，帳密正確也只回 challenge，要收信拿驗證碼，專用帳號做不到
    if (json?.requires_2fa === true) this.block('TWO_FACTOR_REQUIRED')
    const cookie = sessionCookieFrom(res.setCookies)
    const cred: Credential | null = typeof json?.token === 'string' && json.token
      ? { kind: 'bearer', value: json.token }
      : cookie ? { kind: 'cookie', value: cookie } : null
    if (!cred) this.block('LOGIN_FAILED')
    this.token = cred
    return cred
  }

  async call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, opts: CallOpts = {}): Promise<DcsnResponse> {
    if (this.now() < this.blockedUntil) throw new DcsnAuthError('LOGIN_BLOCKED')
    const send = (c: Credential) => dcsnRequest(this.cred.backendUrl, method, path, c.kind === 'bearer'
      ? { ...opts, token: c.value }
      : { ...opts, cookie: `${SESSION_COOKIE}=${c.value}` })
    const used = await this.ensureToken()
    const res = await send(used)
    if (res.status !== 401) return res
    // 只有 token 還是剛才用的那個才清掉；別的請求若已換新 token 就直接用新的
    if (this.token === used) this.token = null
    const fresh = await this.ensureToken()
    const retry = await send(fresh)
    if (retry.status === 401) {
      this.token = null
      this.block('UNAUTHORIZED_AFTER_RELOGIN')
    }
    return retry
  }
}

const sessions = new Map<string, DcsnSession>()

export function getDcsnSession(cred: SiteCredentials, key: string): DcsnSession {
  let s = sessions.get(cred.siteId)
  if (!s) { s = new DcsnSession(cred, key); sessions.set(cred.siteId, s) }
  return s
}

export function dropDcsnSession(siteId: string): void {
  sessions.delete(siteId)
}

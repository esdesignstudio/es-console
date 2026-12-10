// 臘腸狗站台的登入狀態：同站共用一組 token、並行登入合併、登入失敗後 30 分鐘內不再嘗試、401 時重登一次。
// 錯誤訊息一律不帶帳號、密碼或 token。
import { dcsnRequest, type DcsnBody, type DcsnResponse } from './http'
import { decryptSecret } from './secret'

export interface SiteCredentials { siteId: string; backendUrl: string; username: string; passwordEnc: string }

export type DcsnAuthErrorCode = 'LOGIN_FAILED' | 'ACCOUNT_LOCKED' | 'LOGIN_BLOCKED' | 'UNAUTHORIZED_AFTER_RELOGIN'

const MESSAGES: Record<DcsnAuthErrorCode, string> = {
  LOGIN_FAILED: '臘腸狗後台登入失敗，請檢查專用帳號的帳號密碼',
  ACCOUNT_LOCKED: '臘腸狗專用帳號已被鎖定，請稍後再試',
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

type CallOpts = { query?: Record<string, string | number | undefined>; body?: DcsnBody; timeoutMs?: number }

export class DcsnSession {
  private token: string | null = null
  private loginPromise: Promise<string> | null = null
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

  private ensureToken(): Promise<string> {
    if (this.token) return Promise.resolve(this.token)
    // 封鎖期間不能開新的登入（並行請求晚一步處理 401 時也會走到這裡）
    if (this.now() < this.blockedUntil) return Promise.reject(new DcsnAuthError('LOGIN_BLOCKED'))
    // 並行的登入共用同一個 Promise
    this.loginPromise ??= this.login().finally(() => { this.loginPromise = null })
    return this.loginPromise
  }

  private async login(): Promise<string> {
    const password = decryptSecret(this.cred.passwordEnc, this.key)
    const res = await dcsnRequest(this.cred.backendUrl, 'POST', '/dcsn/login', {
      body: { form: { username: this.cred.username, password } },
    })
    const json = res.json as { token?: unknown; error?: unknown } | null
    if (json?.error === 'account_locked') this.block('ACCOUNT_LOCKED')
    if (res.status !== 200 || typeof json?.token !== 'string' || !json.token) this.block('LOGIN_FAILED')
    this.token = json.token
    return json.token
  }

  async call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, opts: CallOpts = {}): Promise<DcsnResponse> {
    if (this.now() < this.blockedUntil) throw new DcsnAuthError('LOGIN_BLOCKED')
    const send = (token: string) => dcsnRequest(this.cred.backendUrl, method, path, { ...opts, token })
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

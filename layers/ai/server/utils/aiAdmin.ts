// es-ai-service 管理 API（/admin/v1/*）的伺服器端用戶端。
// 管理金鑰與內部網址只留在伺服器端：不回傳、不寫進錯誤訊息或 log。
import { createError } from 'h3'

export const AI_SITE_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/

export function assertSiteId(id: string | undefined): string {
  if (!id || !AI_SITE_ID_RE.test(id)) {
    throw createError({ statusCode: 400, statusMessage: 'invalid_site_id', message: '站台代號格式不正確' })
  }
  return id
}

export type Fetcher = (
  url: string,
  init: { method: string, headers: Record<string, string>, body?: string, signal: AbortSignal },
) => Promise<{ status: number, json(): Promise<unknown> }>

export interface AiAdminInit {
  method?: string
  body?: unknown
  query?: Record<string, string | undefined>
}

const DEFAULT_TIMEOUT_MS = 10_000
// 請求一定還沒送出，任何方法都可以換備援
const SAFE_FAILOVER_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'])
// 請求可能已送出，只有 GET 才換備援
const GET_ONLY_FAILOVER_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET'])
const CODE_RE = /^[a-z0-9_.]{1,64}$/
const FIXED_ERROR_MESSAGE = 'AI 服務回應錯誤'

const defaultFetcher: Fetcher = (url, init) => fetch(url, init)

const isAbort = (err: unknown): boolean => (err as any)?.name === 'AbortError'

/** 這個錯誤能不能換備援：'always' 一律、'get' 只有 GET、'never' 不換。 */
function failoverKind(err: unknown): 'always' | 'get' | 'never' {
  if (isAbort(err)) return 'never'
  const codes = [(err as any)?.code, (err as any)?.cause?.code].filter((c): c is string => typeof c === 'string')
  if (codes.some(c => SAFE_FAILOVER_CODES.has(c))) return 'always'
  if (codes.some(c => GET_ONLY_FAILOVER_CODES.has(c))) return 'get'
  // 有 cause 但沒有錯誤碼的 TypeError（底層連線錯誤）；沒有 cause 多半是設定錯誤
  if (err instanceof TypeError && (err as any).cause && codes.length === 0) return 'get'
  return 'never'
}

/** 4xx 訊息：去控制字元、截 200 字。 */
function cleanMessage(m: unknown): string {
  if (typeof m !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  return m.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim().slice(0, 200)
}

const fail = (statusCode: number, statusMessage: string, message: string) =>
  createError({ statusCode, statusMessage, message })

export function createAiAdmin(opts: { token: string, urls: string[], timeoutMs?: number, fetcher?: Fetcher }) {
  const fetcher = opts.fetcher ?? defaultFetcher
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const urls = opts.urls.map(u => u.trim().replace(/\/+$/, '')).filter(Boolean)

  return async function aiAdmin<T>(path: string, init: AiAdminInit = {}): Promise<T> {
    if (!opts.token || urls.length === 0) throw fail(503, 'not_configured', '尚未設定 AI 服務管理金鑰')
    if (!path.startsWith('/') || /(\.\.|[?#\\])/.test(path)) throw fail(400, 'invalid_path', '請求路徑不正確')
    const method = init.method ?? 'GET'

    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined) qs.set(k, v)
    const suffix = `/admin/v1${path}${qs.size ? `?${qs}` : ''}`

    const headers: Record<string, string> = { Authorization: `Bearer ${opts.token}` }
    let body: string | undefined
    if (init.body !== undefined) {
      body = JSON.stringify(init.body)
      headers['Content-Type'] = 'application/json'
    }

    for (const base of urls) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        let res: Awaited<ReturnType<Fetcher>>
        try {
          res = await fetcher(base + suffix, { method, headers, body, signal: controller.signal })
        } catch (err) {
          if (isAbort(err)) throw fail(504, 'timeout', 'AI 服務沒有回應')
          const kind = failoverKind(err)
          if (kind === 'always' || (kind === 'get' && method.toUpperCase() === 'GET')) continue
          throw fail(503, 'unreachable', 'AI 服務無法連線')
        }

        let data: unknown
        try {
          data = await res.json()
        } catch (err) {
          if (isAbort(err)) throw fail(504, 'timeout', 'AI 服務沒有回應')
          data = undefined // 空內容或非 JSON
        }

        if (res.status >= 200 && res.status < 300) return data as T
        if (res.status === 401) throw fail(502, 'bad_admin_token', 'AI 服務設定錯誤')
        const apiErr = (data as any)?.error
        const code = typeof apiErr?.code === 'string' && CODE_RE.test(apiErr.code) ? apiErr.code : 'ai_service_error'
        const message = res.status >= 500 ? '' : cleanMessage(apiErr?.message)
        throw fail(res.status, code, message || FIXED_ERROR_MESSAGE)
      } finally {
        clearTimeout(timer)
      }
    }
    throw fail(503, 'unreachable', 'AI 服務無法連線')
  }
}

/** 從 runtimeConfig 建立（Nitro 會自動匯入 useRuntimeConfig）。 */
export function useAiAdmin(): ReturnType<typeof createAiAdmin> {
  const config = useRuntimeConfig()
  const urls = String(config.aiAdminUrls || '').split(',')
  return createAiAdmin({ token: String(config.aiAdminToken || ''), urls })
}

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
const CONNECT_ERROR_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET'])

const defaultFetcher: Fetcher = (url, init) => fetch(url, init)

const isAbort = (err: unknown): boolean => (err as any)?.name === 'AbortError'

/** 連線失敗：fetch reject、不是逾時，且錯誤碼是連線類，或是沒有錯誤碼的 TypeError。 */
function isConnectFailure(err: unknown): boolean {
  if (isAbort(err)) return false
  const code = (err as any)?.cause?.code ?? (err as any)?.code
  if (typeof code === 'string') return CONNECT_ERROR_CODES.has(code)
  return err instanceof TypeError
}

const fail = (statusCode: number, statusMessage: string, message: string) =>
  createError({ statusCode, statusMessage, message })

export function createAiAdmin(opts: { token: string, urls: string[], timeoutMs?: number, fetcher?: Fetcher }) {
  const fetcher = opts.fetcher ?? defaultFetcher
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const urls = opts.urls.map(u => u.trim().replace(/\/+$/, '')).filter(Boolean)

  return async function aiAdmin<T>(path: string, init: AiAdminInit = {}): Promise<T> {
    if (!opts.token) throw fail(503, 'not_configured', '尚未設定 AI 服務管理金鑰')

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
          res = await fetcher(base + suffix, { method: init.method ?? 'GET', headers, body, signal: controller.signal })
        } catch (err) {
          if (isAbort(err)) throw fail(504, 'timeout', 'AI 服務沒有回應')
          if (isConnectFailure(err)) continue // 只有連線失敗才換下一個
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
        throw fail(
          res.status,
          typeof apiErr?.code === 'string' && apiErr.code ? apiErr.code : 'ai_service_error',
          typeof apiErr?.message === 'string' && apiErr.message ? apiErr.message : 'AI 服務回應錯誤',
        )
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

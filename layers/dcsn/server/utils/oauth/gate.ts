// 總開關關閉時，OAuth 相關路由一律回 503。
import type { H3Event } from 'h3'
import { isMcpEnabled } from '../enabled'

/** 開關開著回 null；關著就設 503 並回傳要送出的內容（json：RFC 6749 風格 JSON；text：純文字）。 */
export function oauthGate(event: H3Event, kind: 'json' | 'text'): { error: string } | string | null {
  if (isMcpEnabled(useRuntimeConfig(event) as Record<string, unknown>)) return null
  setResponseStatus(event, 503)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  if (kind === 'json') return { error: 'temporarily_unavailable' }
  setResponseHeader(event, 'Content-Type', 'text/plain; charset=utf-8')
  return '服務暫時停用'
}

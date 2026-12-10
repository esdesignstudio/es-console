// OAuth 探索文件（RFC 9728 protected resource、RFC 8414 authorization server）與對外網址。
import type { H3Event } from 'h3'
import { getRequestHost, getRequestProtocol } from 'h3'

function parseOrigin(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return null
  try {
    const url = new URL(text)
    return /^https?:$/.test(url.protocol) ? url.origin : null
  } catch {
    return null
  }
}

/** 對外 origin：`runtimeConfig.publicOrigin`，沒設就用請求自己的（寫法同 SSO start）。 */
export function publicOriginOf(event: H3Event): string {
  const configured = parseOrigin((useRuntimeConfig(event) as { publicOrigin?: unknown }).publicOrigin)
  return configured ?? `${getRequestProtocol(event)}://${getRequestHost(event)}`
}

export function resourceMetadata(origin: string) {
  return {
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
  }
}

export function authServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  }
}

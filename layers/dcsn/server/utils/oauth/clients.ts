// OAuth 動態用戶端註冊（RFC 7591），只收公開用戶端。
import { randomBytes } from 'node:crypto'

export interface ClientDoc {
  id: string
  clientId: string
  clientName: string
  redirectUris: string[]
  createdAt: Date
}

export interface ClientRepo {
  insert(doc: Omit<ClientDoc, 'id' | 'createdAt'>): Promise<ClientDoc>
  findByClientId(clientId: string): Promise<ClientDoc | null>
}

export interface RegisteredClient {
  client_id: string
  client_name: string
  redirect_uris: string[]
  token_endpoint_auth_method: 'none'
  grant_types: string[]
  response_types: string[]
}

export interface RegisterError { error: 'invalid_redirect_uri' | 'invalid_client_metadata', error_description: string }

export const MAX_REDIRECT_URIS = 5
export const MAX_CLIENT_NAME = 100
const GRANTS = ['authorization_code', 'refresh_token']

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** https 都可以；http 只允許 localhost／127.0.0.1（任意 port）。不接受網址片段、反斜線、帳密與未正規化的寫法。 */
export function isAllowedRedirectUri(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length > 2000) return false
  // 字串要已是正規化形式，授權時才能逐字比對、302 Location 也才不會被解析差異動手腳。
  if (raw.includes('#') || raw.includes('\\')) return false
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (raw !== u.href || u.hash || u.username || u.password) return false
  if (u.protocol === 'https:') return true
  return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
}

const fail = (error: RegisterError['error'], error_description: string): RegisterError => ({ error, error_description })

export async function registerClient(repo: ClientRepo, body: unknown): Promise<RegisteredClient | RegisterError> {
  if (!isObj(body)) return fail('invalid_client_metadata', '請求內容不正確')
  const uris = body.redirect_uris
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > MAX_REDIRECT_URIS) {
    return fail('invalid_redirect_uri', `redirect_uris 要有 1 到 ${MAX_REDIRECT_URIS} 個`)
  }
  if (!uris.every(isAllowedRedirectUri)) {
    return fail('invalid_redirect_uri', 'redirect_uri 必須是 https，或 http://localhost、http://127.0.0.1')
  }
  const rawName = body.client_name
  if (rawName !== undefined && typeof rawName !== 'string') return fail('invalid_client_metadata', 'client_name 必須是文字')
  const name = (rawName ?? '').trim()
  if (name.length > MAX_CLIENT_NAME) return fail('invalid_client_metadata', `client_name 不能超過 ${MAX_CLIENT_NAME} 字`)
  if (body.token_endpoint_auth_method !== undefined && body.token_endpoint_auth_method !== 'none') {
    return fail('invalid_client_metadata', '只支援公開用戶端（token_endpoint_auth_method 必須是 none）')
  }
  if (body.grant_types !== undefined) {
    const g = body.grant_types
    if (!Array.isArray(g) || !g.every(x => typeof x === 'string' && GRANTS.includes(x))) {
      return fail('invalid_client_metadata', 'grant_types 只能是 authorization_code、refresh_token')
    }
  }
  if (body.response_types !== undefined) {
    const r = body.response_types
    if (!Array.isArray(r) || !r.every(x => x === 'code')) return fail('invalid_client_metadata', 'response_types 只能是 code')
  }
  const redirectUris = [...new Set(uris as string[])]
  const doc = await repo.insert({
    clientId: 'dcli_' + randomBytes(16).toString('base64url'),
    clientName: name || '未命名用戶端',
    redirectUris,
  })
  return {
    client_id: doc.clientId,
    client_name: doc.clientName,
    redirect_uris: doc.redirectUris,
    token_endpoint_auth_method: 'none',
    grant_types: [...GRANTS],
    response_types: ['code'],
  }
}

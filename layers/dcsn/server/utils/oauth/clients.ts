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

/**
 * redirect_uri 白名單（I3，修正第 2 輪收緊到完整網址）。
 * - remote：完整網址逐字相同。claude.ai 自家連接器的回呼是 `https://claude.ai/api/mcp/auth_callback`
 *   （Anthropic 文件也列了 `https://claude.com/api/mcp/auth_callback`），桌面版走同一個回呼。
 *   只限主機還不夠：攻擊者自己發起流程（自己註冊、自己帶 PKCE）時，只要這兩個網域上有任何會保留 query 的轉址，
 *   授權碼就會被轉走，所以路徑固定、不能帶 query。
 * - loopbackHosts：本機用戶端（Claude Code、MCP Inspector 等）用 http 或 https、任意埠、任意路徑。
 * 要加網址時改這裡（見 README「臘腸狗 MCP › redirect_uri 白名單」），不要放寬成「任何 https」或只比主機。
 */
export const REDIRECT_URI_ALLOWLIST = {
  remote: ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback'],
  loopbackHosts: ['localhost', '127.0.0.1', '[::1]'],
} as const

/**
 * 只收白名單。不接受網址片段、反斜線、帳密與未正規化的寫法（大小寫、寫出預設埠、../ 都算未正規化）。
 * 註冊和授權時都會呼叫（白名單上線前註冊的用戶端在授權時會被擋下）。
 */
export function isAllowedRedirectUri(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length > 2000) return false
  if ((REDIRECT_URI_ALLOWLIST.remote as readonly string[]).includes(raw)) return true
  // 字串要已是正規化形式，授權時才能逐字比對、302 Location 也才不會被解析差異動手腳。
  if (raw.includes('#') || raw.includes('\\')) return false
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (raw !== u.href || u.hash || u.username || u.password) return false
  if (!(REDIRECT_URI_ALLOWLIST.loopbackHosts as readonly string[]).includes(u.hostname)) return false
  return u.protocol === 'http:' || u.protocol === 'https:'
}

const fail = (error: RegisterError['error'], error_description: string): RegisterError => ({ error, error_description })

export async function registerClient(repo: ClientRepo, body: unknown): Promise<RegisteredClient | RegisterError> {
  if (!isObj(body)) return fail('invalid_client_metadata', '請求內容不正確')
  const uris = body.redirect_uris
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > MAX_REDIRECT_URIS) {
    return fail('invalid_redirect_uri', `redirect_uris 要有 1 到 ${MAX_REDIRECT_URIS} 個`)
  }
  if (!uris.every(isAllowedRedirectUri)) {
    return fail('invalid_redirect_uri', 'redirect_uri 只接受 https://claude.ai/api/mcp/auth_callback、https://claude.com/api/mcp/auth_callback，或本機（localhost、127.0.0.1、[::1]）的回呼網址')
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

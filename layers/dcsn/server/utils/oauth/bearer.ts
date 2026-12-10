// 驗證 MCP 請求的 Bearer access token。
import { hashToken } from '../secret'
import type { OauthRepo } from './token'

export interface BearerIdentity { sub: string, name: string, grantId: string }

/** 只接受未撤銷、未過期的 access token；refresh token 不能當 access token 用。 */
export async function verifyBearer(repo: Pick<OauthRepo, 'tokens'>, authorization: string | undefined, now: Date): Promise<BearerIdentity | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(String(authorization ?? '').trim())
  if (!m) return null
  const hash = hashToken(m[1]!)
  const t = await repo.tokens.findByHash(hash)
  if (!t || t.kind !== 'access' || t.revokedAt || t.expiresAt <= now) return null
  await repo.tokens.touch(hash, now).catch(() => {})
  return { sub: t.sub, name: t.name, grantId: t.grantId }
}

/** 401 的 `WWW-Authenticate` 值，讓用戶端找到 protected resource metadata。 */
export function bearerChallenge(origin: string): string {
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`
}

/**
 * Figma 外掛的認證（網頁轉 Figma）：一次性連結碼 + 可撤銷的長效 token。
 *
 * 移植自 studio-core。金鑰是 console 專用的 `NUXT_FIGMA_PLUGIN_SECRET`（跟 session secret 分開），
 * 再用 `HMAC(secret, 'es-console:figma-plugin:v1')` 衍生；studio-core 簽的舊 token 在這裡驗不過，外掛要重新連結。
 *  - payload 帶 `typ: 'figma-plugin'`，驗證時檢查；簽章對但 `typ` 不對一樣拒絕。
 *  - token 沒有 `exp`：外掛裝在設計師電腦上長期使用，撤銷靠 DB 的 `FigmaPluginToken.revokedAt`，
 *    所以 `verifyPluginToken` 每次都查 DB。
 */
import { createHash, createHmac } from 'node:crypto'
import jwt from 'jsonwebtoken'
import FigmaPluginToken from '../../models/FigmaPluginToken'

const TOKEN_TYP = 'figma-plugin'

export function pluginTokenKey(jwtSecret: string): string {
  return createHmac('sha256', jwtSecret).update('es-console:figma-plugin:v1').digest('hex')
}

export function signPluginToken(tokenId: string, userId: string, secret: string): string {
  return jwt.sign({ tid: tokenId, sub: userId, typ: TOKEN_TYP }, pluginTokenKey(secret), { algorithm: 'HS256' })
}

export function verifyPluginTokenString(token: string, secret: string): { tokenId: string; userId: string } | null {
  if (typeof token !== 'string' || !token || !secret) return null
  try {
    const decoded = jwt.verify(token, pluginTokenKey(secret), { algorithms: ['HS256'] })
    if (!decoded || typeof decoded !== 'object') return null
    const { tid, sub, typ } = decoded as Record<string, unknown>
    if (typ !== TOKEN_TYP) return null
    if (typeof tid !== 'string' || !tid || typeof sub !== 'string' || !sub) return null
    return { tokenId: tid, userId: sub }
  } catch {
    return null
  }
}

/** 連結碼只存雜湊。碼是 8 碼、10 分鐘、一次性，sha256 就夠（不需要帶金鑰）。 */
export function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex')
}

/** 外掛 token 的簽章金鑰（NUXT_FIGMA_PLUGIN_SECRET，至少 32 字元）；沒設就是伺服器設定錯誤。 */
export function pluginSecret(): string {
  const s = String(useRuntimeConfig().figmaPluginSecret || '')
  if (s.length >= 32) return s
  if (import.meta.dev) return 'dev-only-figma-plugin-secret-not-for-production'
  console.error('[es-console] NUXT_FIGMA_PLUGIN_SECRET 未設定或少於 32 字元')
  throw createError({ statusCode: 500, statusMessage: 'Server misconfigured' })
}

function unauthorized(message: string): never {
  throw createError({ statusCode: 401, statusMessage: message })
}

/**
 * 外掛 API 的認證：`Authorization: Bearer <token>` → 驗簽章與 typ → 查 DB 未撤銷。
 * 成功時在背景更新 `lastUsedAt`（不阻塞回應）。任何失敗一律 401。
 */
export async function verifyPluginToken(event: any): Promise<{ user: any; tokenId: string }> {
  const header = String(getHeader(event, 'authorization') ?? '')
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
  if (!match) unauthorized('未提供外掛 token')

  const claims = verifyPluginTokenString(match[1]!, pluginSecret())
  if (!claims) unauthorized('外掛 token 無效')

  // db.ts 在 import 時就會印連線資訊，延後載入讓純函式的單元測試輸出保持乾淨
  const { connectDb } = await import('../../../../../server/utils/db')
  await connectDb()
  const record: any = await FigmaPluginToken.findOne({ tokenId: claims.tokenId, revokedAt: null }).lean()
  if (!record || String(record.userId) !== claims.userId) unauthorized('外掛 token 已撤銷或無效')

  // console 沒有使用者資料庫，無法得知 StudioCore 帳號是否停用：離職或停用時要到工具頁撤銷他的外掛 token。
  const user = { _id: String(record.userId), displayName: String(record.userName || ''), username: String(record.userName || '') }

  void FigmaPluginToken.updateOne({ _id: record._id }, { $set: { lastUsedAt: new Date() } }).catch(() => {})

  return { user, tokenId: claims.tokenId }
}

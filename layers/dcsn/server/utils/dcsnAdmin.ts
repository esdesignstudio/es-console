// 臘腸狗模組的管理員判斷（Les 決定，2026-12-08）：console 沒有使用者資料庫與角色，
// 改用環境變數 NUXT_DCSN_ADMIN_SUBS 列出管理員的 StudioCore 使用者 id（SSO sub），逗號分隔。
// 沒設或空字串 = 沒有人是管理員。名單只在伺服器端比對，不回給前端。
import type { H3Event } from 'h3'
import type { ConsoleUser } from '../../../../server/utils/session'

/** 'a, b,,c ' → Set{a,b,c}：前後空白去掉、空項目略過。 */
export function parseDcsnAdminSubs(raw: unknown): Set<string> {
  return new Set(String(raw ?? '').split(',').map(s => s.trim()).filter(Boolean))
}

export function isDcsnAdminSub(raw: unknown, sub: string): boolean {
  const s = String(sub ?? '').trim()
  return !!s && parseDcsnAdminSubs(raw).has(s)
}

/** 目前登入的人是不是臘腸狗管理員（沒登入回 false）。 */
export async function isDcsnAdmin(event: H3Event): Promise<boolean> {
  const user = await getConsoleUser(event)
  return !!user && isDcsnAdminSub(useRuntimeConfig(event).dcsnAdminSubs, user.sub)
}

/** 管理員專用 API 用：沒登入 401，不是管理員 403。 */
export async function requireDcsnAdmin(event: H3Event): Promise<ConsoleUser> {
  const user = await requireConsoleUser(event)
  if (!isDcsnAdminSub(useRuntimeConfig(event).dcsnAdminSubs, user.sub)) {
    throw createError({ statusCode: 403, statusMessage: 'forbidden', message: '只有臘腸狗管理員可以使用這個功能' })
  }
  return user
}

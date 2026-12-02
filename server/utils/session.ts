// 登入狀態：h3 的加密 cookie session（8 小時）。es-console 沒有使用者資料庫，只記 { sub, name }。
import type { H3Event } from 'h3'
import { getCookie, useSession } from 'h3'
import { truthy } from './ssoClient'

export interface ConsoleUser {
  sub: string
  name: string
  loginAt: number
}

export const SESSION_NAME = 'es_console_session'
export const SESSION_MAX_AGE_S = 8 * 3600

// 只給 `nuxt dev` 用；正式環境沒設 sessionSecret 就直接報錯。
const DEV_SECRET = 'dev-only-session-secret-not-for-production-use'

export function sessionSecretOf(event: H3Event): string {
  const secret = String(useRuntimeConfig(event).sessionSecret || '')
  if (secret.length >= 32) return secret
  if (import.meta.dev) return DEV_SECRET
  console.error('[es-console] NUXT_SESSION_SECRET 未設定或少於 32 字元')
  throw createError({ statusCode: 500, statusMessage: 'Server misconfigured' })
}

/** NUXT_COOKIE_SECURE 是字串（'false' 要算 false）；預設在 nuxt.config 依環境決定。 */
export const cookieSecureOf = (event: H3Event): boolean => truthy(useRuntimeConfig(event).cookieSecure)

const sessionOf = (event: H3Event) =>
  useSession<Partial<ConsoleUser>>(event, {
    name: SESSION_NAME,
    password: sessionSecretOf(event),
    maxAge: SESSION_MAX_AGE_S,
    sessionHeader: false, // 不接受 x-h3-session 標頭，只認 cookie
    cookie: { httpOnly: true, sameSite: 'lax', path: '/', secure: cookieSecureOf(event) },
  })

export async function getConsoleUser(event: H3Event): Promise<ConsoleUser | null> {
  // 沒帶 session cookie 的請求不要建立匿名 session（避免多寫 cookie，也避免之後登入沿用匿名 session 的建立時間）。
  if (!getCookie(event, SESSION_NAME)) return null
  const { data } = await sessionOf(event)
  if (typeof data.sub !== 'string' || !data.sub || typeof data.name !== 'string') return null
  return { sub: data.sub, name: data.name, loginAt: Number(data.loginAt) || 0 }
}

export async function requireConsoleUser(event: H3Event): Promise<ConsoleUser> {
  const user = await getConsoleUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Unauthorized', data: { error: 'unauthenticated' } })
  return user
}

export async function setConsoleUser(event: H3Event, user: { sub: string; name: string }): Promise<void> {
  // 登入一律換新 session：新的 id、createdAt = 登入時間（8 小時從登入算起），不沿用舊的（可能是匿名的）。
  await (await sessionOf(event)).clear()
  // h3 會從請求的 Cookie 標頭再讀回舊 session，所以要把它從標頭拿掉，下一個 useSession 才會建立新的。
  const headers = event.node.req.headers
  if (typeof headers.cookie === 'string')
    headers.cookie = headers.cookie.split(';').filter((c) => c.trim().split('=')[0] !== SESSION_NAME).join(';')
  const session = await sessionOf(event)
  await session.update({ sub: user.sub, name: user.name, loginAt: Date.now() })
}

export async function clearConsoleUser(event: H3Event): Promise<void> {
  await (await sessionOf(event)).clear()
}

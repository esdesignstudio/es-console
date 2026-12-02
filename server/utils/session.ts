// 登入狀態：h3 的加密 cookie session（8 小時）。es-console 沒有使用者資料庫，只記 { sub, name }。
import type { H3Event } from 'h3'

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

const sessionOf = (event: H3Event) =>
  useSession<Partial<ConsoleUser>>(event, {
    name: SESSION_NAME,
    password: sessionSecretOf(event),
    maxAge: SESSION_MAX_AGE_S,
    cookie: { httpOnly: true, sameSite: 'lax', path: '/', secure: Boolean(useRuntimeConfig(event).cookieSecure) },
  })

export async function getConsoleUser(event: H3Event): Promise<ConsoleUser | null> {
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
  const session = await sessionOf(event)
  await session.update({ sub: user.sub, name: user.name, loginAt: Date.now() })
}

export async function clearConsoleUser(event: H3Event): Promise<void> {
  await (await sessionOf(event)).clear()
}

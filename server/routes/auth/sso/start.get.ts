// GET /auth/sso/start[?return=/path] → 302 到 StudioCore 的同意畫面。
// 產生一次性的 state（CSRF）與 PKCE code_verifier，簽進短命 HTTP-only cookie（10 分鐘）；verifier 不離開伺服器。
import { safeRedirect } from '../../../utils/safeRedirect'
import { sessionSecretOf } from '../../../utils/session'
import {
  SSO_STATE_COOKIE,
  SSO_STATE_TTL_S,
  authorizeUrl,
  createPkcePair,
  newState,
  redirectUriOf,
  signStateCookie,
  ssoConfigOf,
  ssoReady,
} from '../../../utils/ssoClient'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const runtime = useRuntimeConfig(event)
  const config = ssoConfigOf(runtime)
  if (!ssoReady(config)) {
    console.warn('[es-console] SSO 設定不完整（issuer／client id／client secret）：StudioCore 登入無法使用')
    return sendRedirect(event, '/login-error?code=config', 302)
  }

  // redirect_uri 由 NUXT_PUBLIC_ORIGIN 推出來；沒設時用請求自己的 origin（本機開發）。
  const origin = parseOrigin(runtime.publicOrigin) ?? `${getRequestProtocol(event)}://${getRequestHost(event)}`
  const redirectUri = redirectUriOf(origin)

  const state = newState()
  const { verifier, challenge } = createPkcePair()
  const returnTo = safeRedirect(getQuery(event).return)

  setCookie(event, SSO_STATE_COOKIE, signStateCookie({ st: state, cv: verifier, rd: returnTo, ru: redirectUri }, sessionSecretOf(event)), {
    httpOnly: true,
    // lax：callback 是 StudioCore 跨站轉址回來的頂層導覽，strict 的 cookie 不會被送出。
    sameSite: 'lax',
    path: '/',
    secure: Boolean(runtime.cookieSecure),
    maxAge: SSO_STATE_TTL_S,
  })

  return sendRedirect(event, authorizeUrl(config, { state, challenge, redirectUri }), 302)
})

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

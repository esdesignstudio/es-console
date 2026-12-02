// GET /auth/sso/callback?code&state → 建立登入狀態，302 回原本的頁面；失敗導到 /login-error?code=…。
// 三道保護：state 比對（CSRF）、state cookie 只能用一次、PKCE。
// StudioCore 的 access_token 只在這個請求裡用來讀一次 userinfo，不會被存下來，也不寫 log。
// 非管理員的帳號由 StudioCore 端拒絕（回 error=access_denied 或不發 code），這裡不看角色。
import { safeRedirect } from '../../../utils/safeRedirect'
import { cookieSecureOf, sessionSecretOf, setConsoleUser } from '../../../utils/session'
import {
  SSO_STATE_COOKIE,
  exchangeCode,
  redirectUriOf,
  ssoConfigOf,
  ssoReady,
  stateMatches,
  verifyStateCookie,
} from '../../../utils/ssoClient'

type ErrorCode = 'denied' | 'state' | 'provider' | 'config'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const runtime = useRuntimeConfig(event)
  const config = ssoConfigOf(runtime)
  const fail = (code: ErrorCode) => sendRedirect(event, `/login-error?code=${code}`, 302)

  // 不管結果如何，state cookie 都只能用一次。
  const cookie = getCookie(event, SSO_STATE_COOKIE)
  if (cookie !== undefined) {
    deleteCookie(event, SSO_STATE_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: cookieSecureOf(event) })
  }

  if (!ssoReady(config)) return fail('config')

  // 先驗 state，才看提供者回報的錯誤：否則任何人都能用 `?error=access_denied` 讓別人看到沒做過的事。
  const query = getQuery(event)
  const state = verifyStateCookie(cookie, sessionSecretOf(event))
  if (!state || !stateMatches(state.st, query.state)) return fail('state')

  if (typeof query.error === 'string' && query.error) return fail(query.error === 'access_denied' ? 'denied' : 'provider')

  const code = typeof query.code === 'string' ? query.code : ''
  if (!code) return fail('provider')

  // token 交換要用當初送出去的 redirect_uri（記在 cookie 裡）。
  const exchange = await exchangeCode(config, { code, verifier: state.cv, redirectUri: state.ru || redirectUriOf(`${getRequestProtocol(event)}://${getRequestHost(event)}`) })
  if (!exchange.ok) {
    console.warn(`[es-console] StudioCore 登入失敗：${exchange.reason}`)
    // StudioCore 拒絕非管理員時，token 端點回 4xx：和一般的提供者錯誤分開不了，統一顯示 provider。
    return fail('provider')
  }

  await setConsoleUser(event, { sub: exchange.user.sub, name: exchange.user.name ?? exchange.user.sub })
  return sendRedirect(event, safeRedirect(state.rd), 302)
})

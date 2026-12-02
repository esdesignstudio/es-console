// 全站登入檢查：沒登入的 API 回 401，頁面導去 StudioCore 登入。
import { authDecision } from '../utils/authGuard'
import { getConsoleUser } from '../utils/session'

export default defineEventHandler(async (event) => {
  const path = event.path
  // 公開路徑不碰 session，也就不需要 secret（例如 /healthz）。
  if (authDecision(path, false) === 'allow') return
  const decision = authDecision(path, (await getConsoleUser(event)) !== null)
  if (decision === 'allow') return
  setResponseHeader(event, 'Cache-Control', 'no-store')
  if (decision === 'unauthorized') {
    setResponseStatus(event, 401)
    return { error: 'unauthenticated' }
  }
  return sendRedirect(event, `/auth/sso/start?return=${encodeURIComponent(path)}`, 302)
})

// 哪些路徑不用登入，以及沒登入時怎麼處理（純函式，給 server/middleware/00.auth.ts 用）。
const PUBLIC_EXACT = new Set([
  '/healthz',
  '/login-error',
  '/auth/sso/start',
  '/auth/sso/callback',
  '/auth/logout',
  // 由路由自己決定 404 或登入。
  '/auth/dev-login',
  '/favicon.ico',
  // 臘腸狗 MCP 與 OAuth 的機器端點（授權頁 /oauth/authorize 仍要登入）；各端點自己驗 Bearer token。
  '/mcp',
  '/oauth/token',
  '/oauth/register',
])
// /api/figma-plugin/：Figma 外掛的 API（工具模組），不用 cookie，每個 handler 自己驗 Bearer 外掛 token。
// /.well-known/oauth-：OAuth 探索文件（protected-resource、authorization-server）。
const PUBLIC_PREFIX = ['/_nuxt/', '/api/figma-plugin/', '/.well-known/oauth-']

export type AuthDecision = 'allow' | 'login' | 'unauthorized'

export function authDecision(path: string, hasUser: boolean): AuthDecision {
  if (hasUser) return 'allow'
  const pathname = path.split(/[?#]/)[0] ?? ''
  if (PUBLIC_EXACT.has(pathname) || PUBLIC_PREFIX.some((p) => pathname.startsWith(p))) return 'allow'
  return pathname === '/api' || pathname.startsWith('/api/') ? 'unauthorized' : 'login'
}

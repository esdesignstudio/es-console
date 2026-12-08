import { describe, expect, it } from 'vitest'
import { authDecision } from '../server/utils/authGuard'

describe('authDecision', () => {
  it('公開路徑不用登入', () => {
    for (const p of ['/healthz', '/auth/sso/start', '/auth/sso/callback', '/login-error', '/_nuxt/app.js'])
      expect(authDecision(p, false)).toBe('allow')
  })
  it('公開路徑帶查詢字串也一樣', () => {
    expect(authDecision('/login-error?code=denied', false)).toBe('allow')
    expect(authDecision('/auth/sso/start?return=%2Fai%2Fsites', false)).toBe('allow')
  })
  it('沒登入：API 回 401，頁面導去登入', () => {
    expect(authDecision('/api/ai/sites', false)).toBe('unauthorized')
    expect(authDecision('/api/me', false)).toBe('unauthorized')
    expect(authDecision('/ai/sites', false)).toBe('login')
    expect(authDecision('/', false)).toBe('login')
  })
  it('有登入都放行', () => {
    expect(authDecision('/api/ai/sites', true)).toBe('allow')
    expect(authDecision('/ai/sites', true)).toBe('allow')
  })
  it('dev-login 不算公開（由路由自己決定 404）', () => {
    expect(authDecision('/auth/dev-login', false)).toBe('allow')
  })
  it('長得像公開路徑的前綴不會被放行', () => {
    expect(authDecision('/healthz-x', false)).toBe('login')
    expect(authDecision('/auth/sso/startx', false)).toBe('login')
    expect(authDecision('/login-errors', false)).toBe('login')
    expect(authDecision('/_nuxtx/a', false)).toBe('login')
  })
  it('Figma 外掛 API 不用 session（handler 自己驗 Bearer token），其他工具 API 照樣要登入', () => {
    expect(authDecision('/api/figma-plugin/exchange', false)).toBe('allow')
    expect(authDecision('/api/figma-plugin/captures/x/draw?pluginVersion=3.0.0', false)).toBe('allow')
    expect(authDecision('/api/figma-pluginx', false)).toBe('unauthorized')
    expect(authDecision('/api/tools/figma-plugin/link-code', false)).toBe('unauthorized')
  })
  it('MCP 與 OAuth 的機器端點不用 session，授權頁要登入', () => {
    for (const p of ['/mcp', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/oauth/token', '/oauth/register'])
      expect(authDecision(p, false)).toBe('allow')
    expect(authDecision('/oauth/authorize?client_id=x', false)).toBe('login')
    expect(authDecision('/mcpx', false)).toBe('login')
    expect(authDecision('/api/dcsn/sites', false)).toBe('unauthorized')
  })
})

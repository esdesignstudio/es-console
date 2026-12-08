import { oauthGate } from '../../utils/oauth/gate'
import { mongoOauthRepo } from '../../utils/deps'
import { startAuthorize } from '../../utils/oauth/authorize'
import { publicOriginOf } from '../../utils/oauth/metadata'

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

// GET /oauth/authorize：沒登入由核心 00.auth.ts 先導去 SSO，登入後回到這裡。
// client_id 或 redirect_uri 不對時不能轉址，直接回 400 的簡單頁面。
export default defineEventHandler(async (event) => {
  const off = oauthGate(event, 'text')
  if (off) return off
  setResponseHeader(event, 'Cache-Control', 'no-store')
  try {
    const { redirect } = await startAuthorize(mongoOauthRepo(), getQuery(event), new Date(), publicOriginOf(event))
    return sendRedirect(event, redirect, 302)
  } catch (e) {
    const status = (e as { statusCode?: number })?.statusCode
    if (status !== 400) throw e
    setResponseStatus(event, 400)
    setResponseHeader(event, 'Content-Type', 'text/html; charset=utf-8')
    const msg = escapeHtml(String((e as { message?: string }).message || '授權請求不正確'))
    return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>無法連線</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>無法連線</h1><p>${msg}</p></body></html>`
  }
})

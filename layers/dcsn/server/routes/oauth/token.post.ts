import { oauthGate } from '../../utils/oauth/gate'
import { mongoOauthRepo } from '../../utils/deps'
import { publicOriginOf } from '../../utils/oauth/metadata'
import { exchangeToken, oauthErrorStatus, type TokenForm } from '../../utils/oauth/token'

/** 取表單欄位：readBody 已解析成物件就用；否則自己讀原始內容用 URLSearchParams 解析。 */
async function readForm(event: Parameters<typeof readBody>[0]): Promise<TokenForm> {
  const body = await readBody(event).catch(() => undefined)
  if (body && typeof body === 'object') {
    const out: TokenForm = {}
    for (const [k, v] of Object.entries(body as Record<string, unknown>)) if (typeof v === 'string') out[k] = v
    return out
  }
  const raw = typeof body === 'string' ? body : await readRawBody(event, 'utf8').catch(() => undefined)
  const out: TokenForm = {}
  if (raw) for (const [k, v] of new URLSearchParams(raw)) out[k] = v
  return out
}

// POST /oauth/token（application/x-www-form-urlencoded）：不讀 cookie，不需登入。
export default defineEventHandler(async (event) => {
  const off = oauthGate(event, 'json')
  if (off) return off
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Pragma', 'no-cache')
  const out = await exchangeToken(mongoOauthRepo(), await readForm(event), new Date(), publicOriginOf(event))
  if ('error' in out) {
    setResponseStatus(event, oauthErrorStatus(out))
    return out
  }
  return out
})

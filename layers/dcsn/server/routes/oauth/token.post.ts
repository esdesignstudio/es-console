import { oauthGate } from '../../utils/oauth/gate'
import { mongoOauthRepo, oauthAuditOf } from '../../utils/deps'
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
  const a = oauthAuditOf(event)
  // 重新連線時取代同一人、同一個回呼網址的舊連線：每撤一條記一筆（紀錄寫不進去就不撤）
  const out = await exchangeToken(mongoOauthRepo(), await readForm(event), new Date(), publicOriginOf(event), async (r) => {
    await a.ensureAuditStore()
    await a.audit({ actor: { sub: r.sub, name: r.name }, module: 'dcsn', action: 'dcsn.oauth.revoke', target: `${r.clientName}（重新連線時取代）`.slice(0, 80), result: 'ok', ip: a.ip })
  })
  if ('error' in out) {
    setResponseStatus(event, oauthErrorStatus(out))
    return out
  }
  return out
})

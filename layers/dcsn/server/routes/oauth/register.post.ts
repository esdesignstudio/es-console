import { oauthGate } from '../../utils/oauth/gate'
import { mongoOauthRepo } from '../../utils/deps'
import { registerClient } from '../../utils/oauth/clients'

// POST /oauth/register：動態註冊公開用戶端（不讀 cookie、不需登入）。
export default defineEventHandler(async (event) => {
  const off = oauthGate(event, 'json')
  if (off) return off
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const out = await registerClient(mongoOauthRepo().clients, await readBody(event).catch(() => null))
  if ('error' in out) {
    setResponseStatus(event, 400)
    return out
  }
  setResponseStatus(event, 201)
  return out
})

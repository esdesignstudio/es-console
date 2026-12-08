import { mongoOauthRepo, oauthAuditOf } from '../../../utils/deps'
import { consent } from '../../../utils/oauth/authorize'

// 按下允許或拒絕。CSRF 由核心 01.csrf.ts 的 Origin 檢查負責。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const body = await readBody(event).catch(() => null) as { req?: unknown, approve?: unknown } | null
  if (typeof body?.req !== 'string' || typeof body.approve !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'bad_request', message: '請求內容不正確' })
  }
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return consent(mongoOauthRepo(), { sub: user.sub, name: user.name }, { req: body.req, approve: body.approve }, new Date(), oauthAuditOf(event))
})

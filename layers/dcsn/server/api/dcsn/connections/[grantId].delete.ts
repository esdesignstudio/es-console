import { mongoOauthRepo, oauthAuditOf } from '../../../utils/deps'
import { revokeConnection } from '../../../utils/oauth/authorize'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  await revokeConnection(mongoOauthRepo(), { sub: user.sub, name: user.name }, String(getRouterParam(event, 'grantId')), new Date(), oauthAuditOf(event))
  return { ok: true }
})

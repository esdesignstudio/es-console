// 管理員：撤銷任何人的連線（整條 grant 的 access 與 refresh），記 dcsn.oauth.admin_revoke。
import { requireDcsnAdmin } from '../../../../utils/dcsnAdmin'
import { mongoOauthRepo, oauthAuditOf } from '../../../../utils/deps'
import { revokeAnyConnection } from '../../../../utils/oauth/authorize'

export default defineEventHandler(async (event) => {
  const admin = await requireDcsnAdmin(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  await revokeAnyConnection(mongoOauthRepo(), { sub: admin.sub, name: admin.name }, String(getRouterParam(event, 'grantId')), new Date(), oauthAuditOf(event))
  return { ok: true }
})

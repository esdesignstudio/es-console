// 管理員：所有人的有效連線（不含 token）。
import { requireDcsnAdmin } from '../../../../utils/dcsnAdmin'
import { mongoOauthRepo } from '../../../../utils/deps'
import { listAllConnections } from '../../../../utils/oauth/authorize'

export default defineEventHandler(async (event) => {
  await requireDcsnAdmin(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return listAllConnections(mongoOauthRepo(), new Date())
})

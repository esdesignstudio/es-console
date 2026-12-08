import { mongoOauthRepo } from '../../../utils/deps'
import { listConnections } from '../../../utils/oauth/authorize'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return listConnections(mongoOauthRepo(), user.sub, new Date())
})

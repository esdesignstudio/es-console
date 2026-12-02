import { parsePatchBody, updateSite } from '../../../../utils/siteService'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const id = assertSiteId(getRouterParam(event, 'id'))
  const patch = parsePatchBody(await readBody(event))
  return updateSite(siteDepsOf(event, user), id, patch)
})

import { createSite, parseCreateBody } from '../../../utils/siteService'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const body = parseCreateBody(await readBody(event))
  assertSiteId(body.site_id)
  return createSite(siteDepsOf(event, user), body)
})

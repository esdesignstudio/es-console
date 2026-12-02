import { TOKEN_RESPONSE_HEADERS, rotateSiteToken } from '../../../../utils/siteService'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const id = assertSiteId(getRouterParam(event, 'id'))
  const out = await rotateSiteToken(siteDepsOf(event, user), id)
  for (const [k, v] of Object.entries(TOKEN_RESPONSE_HEADERS)) setResponseHeader(event, k, v)
  return out
})

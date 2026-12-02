import { parseKeyBody, setSiteKey } from '../../../../utils/siteService'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const id = assertSiteId(getRouterParam(event, 'id'))
  const key = parseKeyBody(await readBody(event))
  return setSiteKey(siteDepsOf(event, user), id, key)
})

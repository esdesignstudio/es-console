import type { AiSite } from '../../../../../shared/types'

export default defineEventHandler(async (event) => {
  await requireConsoleUser(event)
  const id = assertSiteId(getRouterParam(event, 'id'))
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return useAiAdmin()<AiSite>(`/sites/${id}`, { method: 'GET' })
})

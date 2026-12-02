import type { AiSite } from '../../../../shared/types'

export default defineEventHandler(async (event) => {
  await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return useAiAdmin()<AiSite[]>('/sites', { method: 'GET' })
})

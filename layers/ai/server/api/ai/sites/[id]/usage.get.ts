import type { AiUsageMonth } from '../../../../../shared/types'
import { monthRangeToQuery, parseMonthRange } from '../../../../utils/usageCsv'

export default defineEventHandler(async (event) => {
  await requireConsoleUser(event)
  const id = assertSiteId(getRouterParam(event, 'id'))
  const q = getQuery(event)
  const query = monthRangeToQuery(parseMonthRange(q.from, q.to))
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return useAiAdmin()<{ months: AiUsageMonth[] }>(`/sites/${id}/usage`, { method: 'GET', query })
})

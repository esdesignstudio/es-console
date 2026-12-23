import type { AiPricing } from '../../../shared/types'
import { monthRangeToQuery, parseMonthRange } from '../../utils/usageCsv'

// 訂價參考：from/to 是 YYYY-MM（含），沒給時預設含本月在內的近 3 個月。只讀，不記操作紀錄。
export default defineEventHandler(async (event) => {
  await requireConsoleUser(event)
  const q = getQuery(event)
  const query = q.from || q.to ? monthRangeToQuery(parseMonthRange(q.from, q.to)) : undefined
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return useAiAdmin()<AiPricing>('/pricing', { method: 'GET', query })
})

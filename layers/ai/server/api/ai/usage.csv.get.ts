import { exportUsageCsv } from '../../utils/usageCsv'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const q = getQuery(event)
  const { filename, csv } = await exportUsageCsv(siteDepsOf(event, user), { from: q.from, to: q.to, sites: q.sites })
  setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
  setResponseHeader(event, 'Content-Disposition', `attachment; filename="${filename}"`)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return csv
})

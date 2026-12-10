import { dcsnDepsOf } from '../../../utils/deps'
import { listSchemaBackups } from '../../../utils/schemaPlans'

// schema 備份清單（新到舊，最多 200 筆，不含 schema 本體）。?siteId= 只看某一站。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const siteId = getQuery(event).siteId
  return listSchemaBackups(dcsnDepsOf(event, user), typeof siteId === 'string' && siteId ? { siteId } : {})
})

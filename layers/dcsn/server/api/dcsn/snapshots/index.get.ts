import { dcsnDepsOf } from '../../../utils/deps'
import { listSnapshots } from '../../../utils/content'

// 內容快照清單（新到舊，每頁 50 筆，不含內容全文）。?siteId= 只看某一站；?page= 頁碼。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const q = getQuery(event)
  const siteId = typeof q.siteId === 'string' && q.siteId ? q.siteId : undefined
  return listSnapshots(dcsnDepsOf(event, user), { ...(siteId ? { siteId } : {}), page: Number(q.page) || 1 })
})

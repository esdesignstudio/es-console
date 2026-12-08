import { dcsnDepsOf } from '../../../utils/deps'
import { getSnapshot } from '../../../utils/content'

// 單筆快照（含寫入前的內容，給 PM 查看）。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return getSnapshot(dcsnDepsOf(event, user), String(getRouterParam(event, 'id')))
})

// 前端用來決定要不要顯示「連線 › 所有人」：只回自己是不是管理員，不回名單。
import { isDcsnAdminSub } from '../../../utils/dcsnAdmin'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return { isAdmin: isDcsnAdminSub(useRuntimeConfig(event).dcsnAdminSubs, user.sub) }
})

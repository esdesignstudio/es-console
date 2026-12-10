import { dcsnDepsOf } from '../../../utils/deps'
import { listMyDrops } from '../../../utils/media'

// 只回自己、還沒過期的項目。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return listMyDrops(dcsnDepsOf(event, user), user.sub, new Date())
})

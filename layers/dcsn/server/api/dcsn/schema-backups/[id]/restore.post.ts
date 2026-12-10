import { dcsnDepsOf } from '../../../../utils/deps'
import { restoreBackup } from '../../../../utils/schemaPlans'

// 用備份還原 schema：先備份現況，再寫回，讀回雜湊必須和備份相同。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return restoreBackup(dcsnDepsOf(event, user), user, String(getRouterParam(event, 'id')))
})

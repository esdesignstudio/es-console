import { dcsnDepsOf } from '../../../../utils/deps'
import { approvePlan } from '../../../../utils/schemaPlans'

// 核准 schema 計畫：只有提出者本人（console 登入的 sub 等於提出計畫的 OAuth sub）、計畫還沒過期才行。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return approvePlan(dcsnDepsOf(event, user), user, String(getRouterParam(event, 'id')))
})

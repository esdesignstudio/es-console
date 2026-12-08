import { dcsnDepsOf } from '../../../../utils/deps'
import { rejectPlan } from '../../../../utils/schemaPlans'

// 拒絕 schema 計畫：只有提出者本人。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return rejectPlan(dcsnDepsOf(event, user), user, String(getRouterParam(event, 'id')))
})

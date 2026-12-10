import { dcsnDepsOf } from '../../../utils/deps'
import { getPlanView } from '../../../utils/schemaPlans'

// 核准頁讀取計畫（摘要，不含 schema 本體）。任何 console 使用者都看得到，只有提出者能核准。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return getPlanView(dcsnDepsOf(event, user), user, String(getRouterParam(event, 'id')))
})

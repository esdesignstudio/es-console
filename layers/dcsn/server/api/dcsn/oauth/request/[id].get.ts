import { getRequestView } from '../../../../utils/oauth/authorize'
import { mongoOauthRepo } from '../../../../utils/deps'

// 同意頁讀取要顯示的資料（用戶端名稱、目前登入者、期限）。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return getRequestView(mongoOauthRepo(), String(getRouterParam(event, 'id')), { sub: user.sub, name: user.name }, new Date())
})

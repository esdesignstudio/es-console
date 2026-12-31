import { checkNow, findSite, siteViews } from '../../../../utils/monitorStore'

// 立即檢查：只寫紀錄，不發通知。
export default defineEventHandler(async (event) => {
  await requireConsoleUser(event)
  const site = await findSite(getRouterParam(event, 'id'))
  const id = String(site._id)
  await checkNow({ id, url: site.url }, 25_000) // nginx 30 秒會切斷，要在那之前回答
  const [view] = await siteViews({ _id: id })
  if (!view) throw createError({ statusCode: 404, data: { message: '找不到監控項目' } })
  return view
})

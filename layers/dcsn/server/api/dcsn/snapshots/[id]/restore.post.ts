import { dcsnDepsOf } from '../../../../utils/deps'
import { restoreSnapshot } from '../../../../utils/content'

// 用內容快照還原：body { publish?: boolean, confirmChanged?: boolean }。
// 快照之後內容有變動時回 { status: 'needs_confirm', diff }，要帶 confirmChanged: true 再送一次才會寫入。
export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const body = (await readBody(event).catch(() => null)) as { publish?: unknown, confirmChanged?: unknown } | null
  return restoreSnapshot(dcsnDepsOf(event, user), user, String(getRouterParam(event, 'id')), {
    publish: body?.publish === true,
    confirmChanged: body?.confirmChanged === true,
  })
})

import FigmaPluginToken from '../../../../models/FigmaPluginToken'
import { connectDb } from '../../../../../../../server/utils/db'
import { requireToolsUser } from '../../../../utils/toolsUser'
import { recordAudit, requestIp } from '../../../../../../../server/utils/audit'

const TOKEN_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** DELETE /api/tools/figma-plugin/tokens/:id — 撤銷自己的外掛 token；外掛下一個請求就會 401。 */
export default defineEventHandler(async (event) => {
  const { user } = await requireToolsUser(event)
  await connectDb()

  const id = getRouterParam(event, 'id') || ''
  if (!TOKEN_ID_RE.test(id)) throw createError({ statusCode: 400, statusMessage: 'ID 格式不正確' })

  const result = await FigmaPluginToken.updateOne(
    { tokenId: id, userId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
  )
  if (result.matchedCount === 0) throw createError({ statusCode: 404, statusMessage: '找不到這個外掛連線' })
  await recordAudit({ actor: { sub: user._id, name: user.displayName }, module: 'tools', action: 'figma.revokeToken', target: `token:${id.slice(0, 8)}`, result: 'ok', ip: requestIp(event) })

  return { success: true }
})

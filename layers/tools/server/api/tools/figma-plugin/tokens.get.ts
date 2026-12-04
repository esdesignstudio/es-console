import FigmaPluginToken from '../../../models/FigmaPluginToken'
import { connectDb } from '../../../../../../server/utils/db'
import { requireToolsUser } from '../../../utils/toolsUser'

/** GET /api/tools/figma-plugin/tokens — 自己尚未撤銷的外掛 token（不含 token 字串本身）。 */
export default defineEventHandler(async (event) => {
  const { user } = await requireToolsUser(event)
  await connectDb()

  const tokens: any[] = await FigmaPluginToken.find({ userId: user._id, revokedAt: null })
    .sort({ createdAt: -1 })
    .lean()

  return {
    success: true,
    data: tokens.map(t => ({
      id: t.tokenId,
      label: t.label,
      createdAt: t.createdAt,
      lastUsedAt: t.lastUsedAt,
    })),
  }
})

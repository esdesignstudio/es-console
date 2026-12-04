import FigmaCapture from '../../../models/FigmaCapture'
import { verifyPluginToken } from '../../../utils/figmaCapture/pluginToken'
import { toPluginCapture } from '../../../utils/figmaCapture/pluginCapture'

/** GET /api/figma-plugin/captures — 自己最近 20 筆已完成的擷取。 */
export default defineEventHandler(async (event) => {
  const { user } = await verifyPluginToken(event)

  const captures: any[] = await FigmaCapture.find({ createdByUserId: user._id, status: 'done' })
    .select('url createdAt importCode viewports')
    .sort({ createdAt: -1 })
    .limit(20)
    .lean()

  return { captures: captures.map(toPluginCapture) }
})

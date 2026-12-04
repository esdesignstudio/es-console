import FigmaCapture from '../../../../models/FigmaCapture'
import { verifyPluginToken } from '../../../../utils/figmaCapture/pluginToken'
import { toPluginCapture } from '../../../../utils/figmaCapture/pluginCapture'

const CODE_RE = /^[A-Z0-9]{4,16}$/

/** GET /api/figma-plugin/captures/by-code/:code — 用匯入碼找任何人建立的已完成擷取。 */
export default defineEventHandler(async (event) => {
  await verifyPluginToken(event)

  const code = String(getRouterParam(event, 'code', { decode: true }) ?? '').trim().toUpperCase()
  const notFound = () => createError({ statusCode: 404, statusMessage: '找不到這個匯入碼' })
  if (!CODE_RE.test(code)) throw notFound()

  const capture: any = await FigmaCapture.findOne({ importCode: code, status: 'done' })
    .select('url createdAt importCode viewports')
    .lean()
  if (!capture) throw notFound()

  return toPluginCapture(capture)
})

import FigmaLinkCode from '../../../models/FigmaLinkCode'
import { connectDb } from '../../../../../../server/utils/db'
import { requireToolsUser } from '../../../utils/toolsUser'
import { generateCode } from '../../../utils/figmaCapture/codes'
import { hashCode } from '../../../utils/figmaCapture/pluginToken'

const LINK_CODE_TTL_MS = 10 * 60 * 1000

/**
 * POST /api/tools/figma-plugin/link-code — 產生一次性連結碼，讓使用者貼進 Figma 外掛換 token。
 * DB 只存 sha256 雜湊；明碼只在這個回應出現一次。
 */
export default defineEventHandler(async (event) => {
  const { user } = await requireToolsUser(event)
  await connectDb()
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS)
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = generateCode(8)
    try {
      await FigmaLinkCode.create({ codeHash: hashCode(code), userId: user._id, userName: user.displayName, expiresAt })
      return { code, expiresAt }
    } catch (error: any) {
      if (error?.code !== 11000) throw error // 只有雜湊撞到既有碼才重試
    }
  }
  throw createError({ statusCode: 500, statusMessage: '無法產生連結碼，請再試一次' })
})

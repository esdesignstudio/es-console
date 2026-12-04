import FigmaCapture from '../../../models/FigmaCapture'
import { connectDb } from '../../../../../../server/utils/db'
import { requireToolsUser } from '../../../utils/toolsUser'
import { assertPublicUrl } from '../../../utils/figmaCapture/ssrf'
import { generateCode } from '../../../utils/figmaCapture/codes'
import { enqueueCapture } from '../../../utils/figmaCapture/queue'
import { isEnabledFlag } from '~~/layers/tools/shared/figma-capture/enabled'

export default defineEventHandler(async (event) => {
  const { user } = await requireToolsUser(event)
  // 總開關：出口封鎖驗證通過前保持關閉（見 CLAUDE.md「網頁轉 Figma」→ 上線前必做）
  if (!isEnabledFlag(useRuntimeConfig().figmaCaptureEnabled)) {
    throw createError({ statusCode: 503, statusMessage: '網頁轉 Figma 尚未啟用' })
  }
  await connectDb()

  const body = await readBody(event)
  const raw = typeof body?.url === 'string' ? body.url.trim() : ''
  if (!raw || raw.length > 2048) {
    throw createError({ statusCode: 400, statusMessage: '網址格式不正確' })
  }

  let url: URL
  try {
    url = await assertPublicUrl(raw)
  } catch (e: any) {
    if (e?.message === 'BLOCKED_URL') {
      // assertPublicUrl 對格式錯誤與內網位址都丟 BLOCKED_URL，這裡再分辨
      let parsed: URL | null = null
      try { parsed = new URL(raw) } catch { /* 格式錯誤 */ }
      const formatOk = parsed
        && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
        && !parsed.username && !parsed.password && !!parsed.hostname
      throw createError({
        statusCode: 400,
        statusMessage: formatOk ? '不允許擷取內部網路位址' : '網址格式不正確',
      })
    }
    throw createError({ statusCode: 400, statusMessage: '網址格式不正確' })
  }

  const createdByName = (user as any).displayName || (user as any).username
  let doc: any = null
  for (let i = 0; i < 5 && !doc; i++) {
    try {
      doc = await FigmaCapture.create({
        url: url.toString(),
        importCode: generateCode(8),
        createdByUserId: user._id,
        createdByName,
      })
    } catch (e: any) {
      if (e?.code !== 11000) throw e
    }
  }
  if (!doc) throw createError({ statusCode: 500, statusMessage: '無法產生匯入碼，請重試' })

  enqueueCapture(String(doc._id))
  return { success: true, data: { id: String(doc._id), importCode: doc.importCode } }
})

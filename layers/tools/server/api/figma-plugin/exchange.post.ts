import { randomUUID } from 'node:crypto'
import FigmaLinkCode from '../../models/FigmaLinkCode'
import FigmaPluginToken from '../../models/FigmaPluginToken'
import { connectDb } from '../../../../../server/utils/db'
import { hashCode, pluginSecret, signPluginToken } from '../../utils/figmaCapture/pluginToken'

const LABEL_MAX = 50
const DEFAULT_LABEL = 'Figma 外掛'

/**
 * POST /api/figma-plugin/exchange — 外掛用一次性連結碼換長效 token（不需認證，碼本身就是憑證）。
 *
 * 防重放：照 SSO 規則 4，用條件式 `findOneAndUpdate` 原子地取走連結碼（不先讀後寫），
 * 同一個碼第二次來一定拿不到紀錄；取走之後立刻刪除。
 */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const body = ((await readBody(event)) ?? {}) as Record<string, unknown>
  const invalid = () => createError({ statusCode: 400, statusMessage: '連結碼無效或已過期' })

  const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : ''
  if (!code) throw invalid()

  await connectDb()
  const now = new Date()
  const record: any = await FigmaLinkCode.findOneAndUpdate(
    { codeHash: hashCode(code), usedAt: null, expiresAt: { $gt: now } },
    { $set: { usedAt: now } },
    { new: true },
  )
  if (!record) throw invalid()
  await FigmaLinkCode.deleteOne({ _id: record._id }).catch(() => {})

  // console 沒有使用者資料庫：連結碼是登入 console 的人產生的，身分就是它記下的 userId / userName。
  const user = { _id: String(record.userId), name: String(record.userName || '') }

  const rawLabel = typeof body.label === 'string' ? body.label.trim() : ''
  const label = (rawLabel || DEFAULT_LABEL).slice(0, LABEL_MAX)
  const tokenId = randomUUID()
  await FigmaPluginToken.create({ tokenId, userId: user._id, userName: user.name, label })

  const token = signPluginToken(tokenId, user._id, pluginSecret())
  return { token, user: { name: user.name } }
})

import FigmaCapture from '../../../models/FigmaCapture'
import { connectDb } from '../../../../../../server/utils/db'
import { requireToolsUser } from '../../../utils/toolsUser'
import { removeCapture } from '../../../utils/figmaCapture/storage'
import { recordAudit, requestIp } from '../../../../../../server/utils/audit'

const ID_RE = /^[0-9a-f]{24}$/i

export default defineEventHandler(async (event) => {
  const { user } = await requireToolsUser(event)
  await connectDb()

  const id = getRouterParam(event, 'id') || ''
  if (!ID_RE.test(id)) throw createError({ statusCode: 400, statusMessage: 'ID 格式不正確' })

  const c: any = await FigmaCapture.findById(id).select('createdByUserId status url').lean()
  if (!c) throw createError({ statusCode: 404, statusMessage: '找不到這筆擷取紀錄' })

  const isOwner = String(c.createdByUserId) === String(user._id)
  // console 沒有角色資料，只有建立者能刪（studio-core 版管理員也可以）
  if (!isOwner) {
    throw createError({ statusCode: 403, statusMessage: '只有建立者可以刪除' })
  }

  // 執行中的擷取還會寫檔，刪了會留下孤兒資料夾；排隊中的可以刪（runner 讀不到紀錄就直接結束）
  if (c.status === 'running') {
    throw createError({ statusCode: 409, statusMessage: '擷取進行中，完成後才能刪除' })
  }

  await FigmaCapture.deleteOne({ _id: id })
  await removeCapture(id)
  await recordAudit({ actor: { sub: user._id, name: user.displayName }, module: 'tools', action: 'figma.deleteCapture', target: String(c.url), result: 'ok', ip: requestIp(event) })
  return { success: true }
})

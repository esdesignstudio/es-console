import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { connectDb } from '../../../../../../../../server/utils/db'
import { requireToolsUser } from '../../../../../utils/toolsUser'
import { screenshotPath } from '../../../../../utils/figmaCapture/storage'

const ID_RE = /^[0-9a-f]{24}$/i

export default defineEventHandler(async (event) => {
  await requireToolsUser(event)
  await connectDb()

  const id = getRouterParam(event, 'id') || ''
  const viewport = getRouterParam(event, 'viewport') || ''
  if (!ID_RE.test(id) || (viewport !== 'desktop' && viewport !== 'mobile')) {
    throw createError({ statusCode: 400, statusMessage: '參數格式不正確' })
  }

  const file = screenshotPath(id, viewport)
  try {
    await stat(file)
  } catch {
    throw createError({ statusCode: 404, statusMessage: '找不到截圖' })
  }

  setHeader(event, 'Content-Type', 'image/png')
  setHeader(event, 'Cache-Control', 'private, max-age=86400')
  return sendStream(event, createReadStream(file))
})

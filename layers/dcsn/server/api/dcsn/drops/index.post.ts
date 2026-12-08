// 上傳區：PM 把檔案丟到 console，拿到 6 碼代碼之後在 AI 對話裡引用。console 登入 session 的路由（不是 Bearer）。
import { dcsnDepsOf } from '../../../utils/deps'
import { MAX_DROP_FILES, MAX_MEDIA_BYTES, createDrops } from '../../../utils/media'

// multipart 邊界與欄位的額外空間
const MULTIPART_OVERHEAD = 1024 * 1024

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  // readMultipartFormData 會整個 body 讀進記憶體，所以先用 Content-Length 擋；沒有（chunked）也拒絕
  const declared = Number(getRequestHeader(event, 'content-length'))
  if (!Number.isFinite(declared) || declared <= 0 || declared > MAX_DROP_FILES * MAX_MEDIA_BYTES + MULTIPART_OVERHEAD) {
    throw createError({ statusCode: 413, statusMessage: 'too_large', message: '檔案太大：單檔上限 20MB，一次最多 10 個檔案' })
  }
  const parts = ((await readMultipartFormData(event)) ?? []).filter(p => p.filename !== undefined && p.data)
  return createDrops(dcsnDepsOf(event, user), { sub: user.sub, name: user.name }, parts.map(p => ({ filename: p.filename ?? '', data: p.data })))
})

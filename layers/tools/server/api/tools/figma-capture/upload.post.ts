import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import FigmaCapture from '../../../models/FigmaCapture'
import { connectDb } from '../../../../../../server/utils/db'
import { requireToolsUser } from '../../../utils/toolsUser'
import { generateCode } from '../../../utils/figmaCapture/codes'
import { enqueueCapture } from '../../../utils/figmaCapture/queue'
import { captureDir, removeCapture, sourcePath } from '../../../utils/figmaCapture/storage'
import { isEnabledFlag } from '~~/layers/tools/shared/figma-capture/enabled'
import { groupUploads } from '~~/layers/tools/shared/figma-capture/uploadGroups'

const MAX_FILES = 20
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_BYTES = 100 * 1024 * 1024
// multipart 邊界與欄位的額外空間
const MULTIPART_OVERHEAD = 1024 * 1024
const HTML_START = /^(<!doctype\s+html|<html)/i

const bad = (msg: string) => createError({ statusCode: 400, statusMessage: msg })

/** 去掉路徑部分（/ 與 \ 都算），其餘原樣保留 */
const baseName = (n: string) => n.split(/[\\/]/).pop() ?? ''

/** 去掉 UTF-8 BOM 與開頭空白後，檢查是否以 <!doctype html 或 <html 開頭 */
function looksLikeHtml(data: Buffer): boolean {
  const head = data.subarray(0, 1024).toString('utf8').replace(/^\uFEFF/, '').trimStart()
  return HTML_START.test(head)
}

export default defineEventHandler(async (event) => {
  const { user } = await requireToolsUser(event)
  // 總開關：出口封鎖驗證通過前保持關閉（見 CLAUDE.md「網頁轉 Figma」→ 上線前必做）
  if (!isEnabledFlag(useRuntimeConfig().figmaCaptureEnabled)) {
    throw createError({ statusCode: 503, statusMessage: '網頁轉 Figma 尚未啟用' })
  }
  await connectDb()

  // readMultipartFormData 會整個 body 讀進記憶體，所以先用 Content-Length 擋；沒有（chunked）也拒絕
  const declared = Number(getRequestHeader(event, 'content-length'))
  if (!Number.isFinite(declared) || declared <= 0 || declared > MAX_TOTAL_BYTES + MULTIPART_OVERHEAD) {
    throw createError({ statusCode: 413, statusMessage: '檔案合計超過 100MB' })
  }

  const parts = ((await readMultipartFormData(event)) ?? []).filter(p => p.name === 'files' && p.filename !== undefined)
  if (!parts.length) throw bad('請選擇要上傳的 HTML 檔')
  if (parts.length > MAX_FILES) throw bad(`一次最多 ${MAX_FILES} 個檔案`)

  // 先驗證全部檔案；任何一個不合格就整批拒絕，不建紀錄、不寫檔
  const files: { fileName: string; data: Buffer }[] = []
  let total = 0
  for (const p of parts) {
    const fileName = baseName(p.filename ?? '')
    if (!fileName) throw bad('有檔案沒有檔名')
    if (!/\.html?$/i.test(fileName)) throw bad(`${fileName} 不是 HTML 檔`)
    if (p.data.length > MAX_FILE_BYTES) throw bad(`${fileName} 超過 20MB`)
    if (!looksLikeHtml(p.data)) throw bad(`${fileName} 不是 HTML 檔`)
    total += p.data.length
    files.push({ fileName, data: p.data })
  }
  if (total > MAX_TOTAL_BYTES) throw bad('檔案合計超過 100MB')

  const groups = groupUploads(files.map(f => f.fileName))
  const batchId = randomUUID()
  const createdByName = (user as any).displayName || (user as any).username

  const created: { id: string; importCode: string; group: (typeof groups)[number] }[] = []
  const rollback = async () => {
    await Promise.all(created.map(async (c) => {
      try { await FigmaCapture.deleteOne({ _id: c.id }) } catch (e) { console.error('[figma-capture] rollback deleteOne failed', e) }
      try { await removeCapture(c.id) } catch (e) { console.error('[figma-capture] rollback removeCapture failed', e) }
    }))
  }

  try {
    for (const group of groups) {
      let doc: any = null
      for (let i = 0; i < 5 && !doc; i++) {
        try {
          doc = await FigmaCapture.create({
            url: `上傳：${group.label}`,
            source: 'upload',
            label: group.label,
            batchId,
            uploadFiles: group.files.map(f => ({
              viewport: f.kind,
              fileName: f.file.fileName,
              bytes: files[f.file.index]!.data.length,
            })),
            importCode: generateCode(8),
            createdByUserId: user._id,
            createdByName,
          })
        } catch (e: any) {
          if (e?.code !== 11000) throw e
        }
      }
      if (!doc) throw createError({ statusCode: 500, statusMessage: '無法產生匯入碼，請重試' })
      created.push({ id: String(doc._id), importCode: doc.importCode, group })
    }

    for (const c of created) {
      await mkdir(captureDir(c.id), { recursive: true })
      for (const f of c.group.files) {
        await writeFile(sourcePath(c.id, f.kind), files[f.file.index]!.data)
      }
    }
  } catch (e: any) {
    await rollback()
    if (e?.statusCode) throw e
    console.error('[figma-capture] upload failed', e)
    throw createError({ statusCode: 500, statusMessage: '上傳失敗，請重試' })
  }

  // 全部寫完才排隊，避免 worker 讀到還沒寫好的檔
  for (const c of created) enqueueCapture(c.id)

  return {
    success: true,
    data: {
      batchId,
      captures: created.map(c => ({
        id: c.id,
        label: c.group.label,
        importCode: c.importCode,
        files: c.group.files.map(f => ({ fileName: f.file.fileName, viewport: f.kind })),
      })),
    },
  }
})

// 媒體：從公開網址抓圖、上傳區（PM 丟檔案、AI 用代碼引用）、上傳到臘腸狗媒體庫。
// 對外抓圖一律走 tools layer 的 SSRF 防護：每一跳都先 assertPublicUrl、連線時用 publicOnlyLookup（見 CLAUDE.md）。
// 操作紀錄與錯誤訊息都不放檔案內容。
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { basename, join } from 'node:path'
import { assertPublicUrl, publicOnlyLookup } from '../../../tools/server/utils/ssrf'
import type { AuditInput } from '../../../../server/utils/audit'
import { ToolError, cmsCall } from './mcp/context'
import { shortCode } from './secret'
import type { DcsnSession } from './session'
import { assertDcsnAuditReady, type SitesDeps } from './sites'
import { findUnsafeSvg } from './svgSafety'

export const MAX_MEDIA_BYTES = 20 * 1024 * 1024
export const MAX_DROP_FILES = 10
export const DROP_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_REDIRECTS = 3
const FETCH_TIMEOUT_MS = 30_000
const UPLOAD_TIMEOUT_MS = 60_000
const CODE_ATTEMPTS = 5
export const DROP_NOT_FOUND = '找不到這個代碼'

const EXTENSIONS: Record<string, string[]> = {
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'image/svg+xml': ['svg'],
  'application/pdf': ['pdf'],
}
export const ALLOWED_MEDIA_TYPES = Object.keys(EXTENSIONS)
const TYPE_LABEL = 'JPG、PNG、WebP、GIF、SVG、PDF'

// ---- 型別判斷 ----

/** 看檔案內容（magic bytes）判斷類型；不是允許的類型回 null。不看副檔名、不看標頭宣告的 content-type。 */
export function sniffMediaType(data: Buffer): string | null {
  const h = data.subarray(0, 12)
  if (h.length >= 3 && h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff) return 'image/jpeg'
  if (h.length >= 8 && h.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (h.length >= 6 && /^GIF8[79]a$/.test(h.subarray(0, 6).toString('latin1'))) return 'image/gif'
  if (h.length >= 12 && h.subarray(0, 4).toString('latin1') === 'RIFF' && h.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  if (h.length >= 5 && h.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  const head = data.subarray(0, 2048).toString('utf8').replace(/^﻿/, '').trimStart()
  if (/^(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype\s+svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'image/svg+xml'
  return null
}

/**
 * 來源檔名（網址最後一段或使用者給的檔名）→ 可以安全上傳的檔名：
 * 只留最後一段、去掉不安全字元、副檔名跟內容類型不符就換成正確的。結果不會含路徑分隔字元。
 */
export function sanitizeMediaFilename(raw: string, contentType: string): string {
  let name = String(raw)
  try { name = decodeURIComponent(name) } catch { /* 保留原樣 */ }
  name = name.split(/[\\/]/).pop() ?? ''
  name = name.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/\.{2,}/g, '.').replace(/^[._]+(?=\.)/, '').replace(/^\.+/, '')
  const exts = EXTENSIONS[contentType] ?? []
  const dot = name.lastIndexOf('.')
  let stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  stem = stem.slice(0, 80)
  if (!stem) stem = 'image'
  return `${stem}.${exts.includes(ext) ? name.slice(dot + 1) : (exts[0] ?? 'bin')}`
}

// ---- 從公開網址抓圖 ----

export type MediaFetchCode = 'BLOCKED_URL' | 'TOO_LARGE' | 'BAD_TYPE' | 'UNSAFE_SVG' | 'TIMEOUT' | 'TOO_MANY_REDIRECTS' | 'HTTP_ERROR' | 'NETWORK'

const FETCH_MESSAGES: Record<MediaFetchCode, string> = {
  BLOCKED_URL: '這個網址不是公開網址（或轉址到了非公開網址），已被擋下。請換一個公開的圖片網址。',
  TOO_LARGE: '檔案超過 20MB，無法上傳。請換小一點的檔案。',
  BAD_TYPE: `這個網址的內容不是支援的檔案類型（只接受 ${TYPE_LABEL}）。`,
  UNSAFE_SVG: '這個 SVG 含有可執行的程式碼，為了安全不接受。',
  TIMEOUT: '下載圖片逾時，請稍後再試。',
  TOO_MANY_REDIRECTS: '這個網址轉址太多次（最多 3 次），請換一個網址。',
  HTTP_ERROR: '圖片網址回應失敗（不是成功的回應），請確認網址。',
  NETWORK: '連不上這個圖片網址，請確認網址或稍後再試。',
}

/** 抓圖失敗：訊息是給 AI 的中文說明；code 給操作紀錄與測試用。 */
export class MediaFetchError extends ToolError {
  code: MediaFetchCode
  constructor(code: MediaFetchCode, detail?: string) {
    super(detail ? `${detail}。請換一個檔案，或轉成 PNG 再上傳。` : FETCH_MESSAGES[code])
    this.name = 'MediaFetchError'
    this.code = code
  }
}

interface Hop { redirect?: string, type: string, data: Buffer }

function fetchOnce(url: URL, deadline: number): Promise<Hop> {
  return new Promise<Hop>((resolve, reject) => {
    let settled = false
    const done = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn() } }
    const fail = (code: MediaFetchCode) => done(() => { reject(new MediaFetchError(code)); req.destroy() })
    const isHttps = url.protocol === 'https:'
    const req = (isHttps ? httpsRequest : httpRequest)({
      method: 'GET',
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      headers: { 'User-Agent': 'es-console-dcsn/1.0', 'Accept': 'image/*,application/pdf;q=0.9' },
      lookup: publicOnlyLookup as never,
      // 不共用 globalAgent 的 keep-alive 連線池：每個請求都重新經過 publicOnlyLookup（跟 figmaCapture/images.ts 一致）
      agent: false,
    }, (res) => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400) {
        res.resume()
        const loc = res.headers.location
        if (!loc) return fail('HTTP_ERROR')
        return done(() => resolve({ redirect: loc, type: '', data: Buffer.alloc(0) }))
      }
      if (status < 200 || status >= 300) return fail('HTTP_ERROR')
      const type = String(res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
      if (!ALLOWED_MEDIA_TYPES.includes(type)) return fail('BAD_TYPE')
      const declared = Number(res.headers['content-length'])
      if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) return fail('TOO_LARGE')
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > MAX_MEDIA_BYTES) return fail('TOO_LARGE')
        chunks.push(c)
      })
      res.on('end', () => done(() => resolve({ type, data: Buffer.concat(chunks) })))
      res.on('error', () => fail('NETWORK'))
    })
    // 整體逾時（含所有轉址），不只是閒置逾時
    const timer = setTimeout(() => fail('TIMEOUT'), Math.max(1, deadline - Date.now()))
    req.on('error', (e: NodeJS.ErrnoException) => fail(e.message === 'BLOCKED_URL' || e.code === 'EBLOCKED' ? 'BLOCKED_URL' : 'NETWORK'))
    req.end()
  })
}

export async function fetchPublicImage(rawUrl: string, opts: { timeoutMs?: number } = {}): Promise<{ data: Buffer, contentType: string, filename: string }> {
  const deadline = Date.now() + (opts.timeoutMs ?? FETCH_TIMEOUT_MS)
  let current = String(rawUrl)
  for (let hop = 0; ; hop++) {
    let url: URL
    try {
      url = await assertPublicUrl(current)
    } catch {
      throw new MediaFetchError('BLOCKED_URL')
    }
    const res = await fetchOnce(url, deadline)
    if (res.redirect === undefined) {
      // 標頭只是宣告；內容也要真的是允許的類型（擋掉標頭說 PNG、內容是 HTML 的情況）
      const sniffed = sniffMediaType(res.data)
      if (!sniffed) throw new MediaFetchError('BAD_TYPE')
      const unsafe = sniffed === 'image/svg+xml' ? findUnsafeSvg(res.data) : null
      if (unsafe) throw new MediaFetchError('UNSAFE_SVG', unsafe)
      const last = url.pathname.split('/').filter(Boolean).pop() ?? ''
      return { data: res.data, contentType: sniffed, filename: sanitizeMediaFilename(last, sniffed) }
    }
    if (hop >= MAX_REDIRECTS) throw new MediaFetchError('TOO_MANY_REDIRECTS')
    try {
      current = new URL(res.redirect, url).toString() // 下一圈會重新做 SSRF 檢查
    } catch {
      throw new MediaFetchError('BLOCKED_URL')
    }
  }
}

// ---- 上傳到臘腸狗 ----

/** 後台回的 media 物件（欄位見 endpoints.md「media 物件欄位」）：可以直接放進 media 欄位的 value 陣列。 */
export type MediaObject = Record<string, unknown> & { _id: string }

export async function uploadToDcsn(session: DcsnSession, file: { filename: string, contentType: string, data: Buffer }): Promise<MediaObject> {
  // 送進客戶站媒體庫前最後一道檢查（抓網址、上傳區都會經過這裡；也擋掉檢查上線前就存進上傳區的檔案）
  // 自己再 sniff 一次，不只信呼叫端傳的 contentType（以後新增呼叫端也不會漏）
  const isSvg = file.contentType === 'image/svg+xml' || sniffMediaType(file.data) === 'image/svg+xml'
  const unsafe = isSvg ? findUnsafeSvg(file.data) : null
  if (unsafe) throw new MediaFetchError('UNSAFE_SVG', unsafe)
  // endpoints.md「Media 庫」：multipart 欄位名只認 `file`（`files`、`media` 都會 400 error.media_not_found）
  const res = await cmsCall(session, 'POST', '/dcsn/media/upload', {
    body: { multipart: { field: 'file', filename: file.filename, contentType: file.contentType, data: file.data } },
    timeoutMs: UPLOAD_TIMEOUT_MS,
  })
  const j = res.json
  if (isMediaObject(j)) return j
  // 2026-12-11 SIT 實測：上傳不回單一 media 物件（_id 是檔名，PNG 會轉成 WebP）。後台自己的前端照這些位置找 id：
  // 陣列本身、ids、data／list／items／metaList／result，再往下一層的 list／items／data。元素是 id 字串或帶 id／_id 的物件。
  const entries = uploadedEntries(j)
  const full = entries.find(isMediaObject)
  if (full) return full
  const id = entries.map(e => (typeof e === 'string' ? e : isObj(e) ? String(e._id ?? e.id ?? '') : '')).find(Boolean)
  if (id) {
    // 只拿到 id：到媒體列表第一頁找回完整物件（新上傳的排在最前面）
    const list = (await cmsCall(session, 'GET', '/dcsn/media', { query: { page: 1, limit: UPLOAD_LOOKUP_LIMIT } })).json
    const hit = (isObj(list) && Array.isArray(list.metaList) ? list.metaList : []).find(m => isMediaObject(m) && (m._id === id || m.id === id))
    if (hit) return hit as MediaObject
  }
  throw new ToolError('臘腸狗後台回傳的媒體格式不認得，不確定有沒有上傳成功，請到媒體庫確認。')
}

const UPLOAD_LOOKUP_LIMIT = 50
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isMediaObject = (v: unknown): v is MediaObject => isObj(v) && typeof v._id === 'string' && typeof v.path === 'string'

function uploadedEntries(j: unknown): unknown[] {
  const arr = (v: unknown) => (Array.isArray(v) && v.length ? v : null)
  if (arr(j)) return j as unknown[]
  if (!isObj(j)) return []
  const ids = arr(j.ids)
  if (ids) return ids
  for (const k of ['list', 'data', 'items', 'metaList', 'result']) {
    const direct = arr(j[k])
    if (direct) return direct
    const inner = j[k]
    if (isObj(inner)) for (const k2 of ['list', 'items', 'data']) { const a = arr(inner[k2]); if (a) return a }
  }
  return []
}

// ---- 上傳區 ----

export interface DropDoc {
  id: string
  code: string
  ownerSub: string
  ownerName: string
  filename: string
  contentType: string
  size: number
  /** 相對路徑 uploads/dcsn-drops/<檔案 id>；實際讀寫只認最後一段。 */
  path: string
  expiresAt: Date
  createdAt: Date
  /** 已經用這個檔案上傳過的站台代號。 */
  uploadedTo: string[]
}

export type DropInsert = Omit<DropDoc, 'id' | 'createdAt' | 'uploadedTo'>

export interface DropRepo {
  /** 代碼撞號回 null。 */
  insert(doc: DropInsert): Promise<DropDoc | null>
  /** 只找還沒過期的。 */
  findByCode(code: string, now: Date): Promise<DropDoc | null>
  listByOwner(sub: string, now: Date): Promise<DropDoc[]>
  listExpired(now: Date): Promise<DropDoc[]>
  remove(id: string): Promise<void>
  /** 記下這個檔案已經上傳到某個站台（重複記不會重複）。 */
  markUploaded(id: string, siteKey: string): Promise<void>
}

export interface DropFiles {
  /** 存檔，回相對路徑。 */
  write(fileId: string, data: Buffer): Promise<string>
  /** 檔案不存在回 null。 */
  read(path: string): Promise<Buffer | null>
  /** 檔案不存在不算錯。 */
  remove(path: string): Promise<void>
}

export type DropDeps = Pick<SitesDeps, 'audit' | 'ensureAuditStore' | 'ip'> & { drops: DropRepo, files: DropFiles }

const DROPS_DIR = 'uploads/dcsn-drops'

/** 檔案存在 <root>/<檔案 id>；root 預設是工作目錄下的 uploads/dcsn-drops（compose 掛載 /app/uploads）。路徑一律只取最後一段。 */
export function fsDropFiles(root: string = join(process.cwd(), 'uploads', 'dcsn-drops')): DropFiles {
  const abs = (path: string) => join(root, basename(path))
  return {
    async write(fileId, data) {
      await mkdir(root, { recursive: true })
      await writeFile(abs(fileId), data, { flag: 'wx' })
      return `${DROPS_DIR}/${basename(fileId)}`
    },
    async read(path) {
      try { return await readFile(abs(path)) } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw e
      }
    },
    async remove(path) {
      await rm(abs(path), { force: true })
    },
  }
}

const badRequest = (message: string) => createError({ statusCode: 400, statusMessage: 'bad_request', message })

export interface DropView { code: string, filename: string, contentType: string, size: number, createdAt: string, expiresAt: string, uploadedTo: string[] }

export const viewOf = (d: DropDoc): DropView => ({
  code: d.code, filename: d.filename, contentType: d.contentType, size: d.size,
  createdAt: d.createdAt.toISOString(), expiresAt: d.expiresAt.toISOString(), uploadedTo: [...(d.uploadedTo ?? [])],
})

/** 「丟好了」只上傳這段時間內丟的檔案（2026-12-14 Les 決定 30 分鐘），避免把幾天前沒用到的舊檔一起帶上去。 */
export const RECENT_DROP_MINUTES = 30
export const isRecentDrop = (d: Pick<DropDoc, 'createdAt'>, now: Date = new Date()): boolean =>
  now.getTime() - d.createdAt.getTime() <= RECENT_DROP_MINUTES * 60_000

export async function listMyDrops(d: Pick<DropDeps, 'drops'>, sub: string, now: Date = new Date()): Promise<DropView[]> {
  return (await d.drops.listByOwner(sub, now)).map(viewOf)
}

/** 一次存一批檔案；全部驗過才寫入，中途失敗會把這批已存的收回。 */
export async function createDrops(
  d: DropDeps,
  user: { sub: string, name: string },
  files: { filename: string, data: Buffer }[],
  now: Date = new Date(),
): Promise<Pick<DropView, 'code' | 'filename' | 'expiresAt'>[]> {
  if (!files.length) throw badRequest('請選擇要上傳的檔案')
  if (files.length > MAX_DROP_FILES) throw badRequest(`一次最多 ${MAX_DROP_FILES} 個檔案`)
  const checked = files.map((f) => {
    const shown = basename(String(f.filename).replace(/\\/g, '/')) || '檔案'
    if (f.data.length > MAX_MEDIA_BYTES) throw badRequest(`${shown} 超過 20MB`)
    const type = sniffMediaType(f.data)
    if (!type) throw badRequest(`${shown} 不是支援的檔案類型（只接受 ${TYPE_LABEL}）`)
    const unsafe = type === 'image/svg+xml' ? findUnsafeSvg(f.data) : null
    if (unsafe) throw badRequest(`${shown}：${unsafe}。請換一個檔案，或轉成 PNG 再上傳`)
    return { filename: sanitizeMediaFilename(f.filename, type), contentType: type, data: f.data }
  })
  await assertDcsnAuditReady(d)

  const expiresAt = new Date(now.getTime() + DROP_TTL_MS)
  const created: { doc: DropDoc, path: string }[] = []
  const rollback = async () => {
    for (const c of created) {
      try { await d.drops.remove(c.doc.id) } catch { /* 盡力而為 */ }
      try { await d.files.remove(c.path) } catch { /* 盡力而為 */ }
    }
  }
  try {
    for (const f of checked) {
      const path = await d.files.write(randomUUID(), f.data)
      let doc: DropDoc | null = null
      try {
        for (let i = 0; i < CODE_ATTEMPTS && !doc; i++) {
          doc = await d.drops.insert({ code: shortCode(6), ownerSub: user.sub, ownerName: user.name, filename: f.filename, contentType: f.contentType, size: f.data.length, path, expiresAt })
        }
      } catch (e) {
        await d.files.remove(path).catch(() => {})
        throw e
      }
      if (!doc) {
        await d.files.remove(path).catch(() => {})
        throw createError({ statusCode: 500, statusMessage: 'code_unavailable', message: '無法產生代碼，請重試' })
      }
      created.push({ doc, path })
    }
  } catch (e) {
    await rollback()
    throw e
  }
  for (const { doc } of created) {
    await d.audit({
      actor: user, module: 'dcsn', action: 'dcsn.media.drop', target: `drop/${doc.code}`, result: 'ok', ip: d.ip,
      changes: { contentType: [null, doc.contentType], size: [null, doc.size] },
    } satisfies AuditInput)
  }
  return created.map(({ doc }) => ({ code: doc.code, filename: doc.filename, expiresAt: doc.expiresAt.toISOString() }))
}

/** 用代碼取回自己上傳的檔案。不存在、過期、不是本人的、檔案不見了，一律同一句話，不洩漏哪一種。 */
export async function readOwnDrop(d: Pick<DropDeps, 'drops' | 'files'>, sub: string, rawCode: string, now: Date = new Date()): Promise<{ drop: DropDoc, data: Buffer }> {
  const code = String(rawCode ?? '').trim().toUpperCase()
  const drop = /^[A-Z0-9]{6}$/.test(code) ? await d.drops.findByCode(code, now) : null
  if (!drop || drop.ownerSub !== sub) throw new ToolError(DROP_NOT_FOUND)
  const data = await d.files.read(drop.path)
  if (!data) throw new ToolError(DROP_NOT_FOUND)
  return { drop, data }
}

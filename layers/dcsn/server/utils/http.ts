// 對臘腸狗（dcsn CMS）後端的安全請求。
// dcsn layer 依賴 tools layer：對外連線一律走 layers/tools 的 SSRF 防護（送出前 assertPublicUrl、連線時 publicOnlyLookup）。
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { randomBytes } from 'node:crypto'
import { assertPublicUrl, publicOnlyLookup } from '../../../tools/server/utils/ssrf'

export type DcsnBody =
  | { json: unknown }
  | { form: Record<string, string> }
  | { multipart: { field: string; filename: string; contentType: string; data: Buffer } }

export interface DcsnResponse {
  status: number
  json: unknown
  text: string
  /** 回應的 Set-Cookie（新版臘腸狗登入把憑證放在 admin_session cookie）；只給 session.ts 讀，不能進 log 或回應。 */
  setCookies?: string[]
}

export type DcsnHttpErrorCode = 'REDIRECT' | 'TOO_LARGE' | 'TIMEOUT' | 'BLOCKED_URL' | 'NETWORK'

export class DcsnHttpError extends Error {
  code: DcsnHttpErrorCode
  constructor(code: DcsnHttpErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'DcsnHttpError'
    this.code = code
  }
}

const MAX_BYTES = 25 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000

function encodeBody(body: DcsnBody | undefined): { type?: string; data?: Buffer } {
  if (!body) return {}
  if ('json' in body) return { type: 'application/json', data: Buffer.from(JSON.stringify(body.json), 'utf8') }
  if ('form' in body) return { type: 'application/x-www-form-urlencoded', data: Buffer.from(new URLSearchParams(body.form).toString(), 'utf8') }
  const { field, filename, contentType, data } = body.multipart
  const boundary = `----dcsn${randomBytes(12).toString('hex')}`
  const esc = (s: string) => s.replace(/[\r\n"]/g, '_')
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${esc(field)}"; filename="${esc(filename)}"\r\nContent-Type: ${contentType.replace(/[\r\n]/g, '')}\r\n\r\n`, 'utf8')
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
  return { type: `multipart/form-data; boundary=${boundary}`, data: Buffer.concat([head, data, tail]) }
}

export async function dcsnRequest(
  base: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  opts: { token?: string; cookie?: string; query?: Record<string, string | number | undefined>; body?: DcsnBody; timeoutMs?: number } = {},
): Promise<DcsnResponse> {
  // 路徑只准是 /dcsn/ 底下的純路徑：query 走 opts.query；擋掉會被 URL 正規化繞出去的寫法
  if (!path.startsWith('/dcsn/')
    || /[?#\\\u0000-\u001f\u007f]|%2e|%2f|%5c/i.test(path)
    || path.split('/').some(seg => seg === '..' || seg === '.')) throw new Error('BAD_PATH')
  let url: URL
  const baseTrim = base.replace(/\/+$/, '')
  try {
    url = await assertPublicUrl(baseTrim + path)
  } catch {
    throw new DcsnHttpError('BLOCKED_URL')
  }
  // 正規化後仍要落在 <base 路徑>/dcsn/ 之下
  const basePath = new URL(baseTrim).pathname.replace(/\/+$/, '')
  if (!url.pathname.startsWith(`${basePath}/dcsn/`)) throw new Error('BAD_PATH')
  for (const [k, v] of Object.entries(opts.query ?? {})) {
    if (v !== undefined) url.searchParams.set(k, String(v))
  }
  const { type, data } = encodeBody(opts.body)
  // X-CMS-Request：新版臘腸狗的寫入請求沒帶這個標頭會回 403（CSRF 防護）；舊版會忽略，一律帶上。
  const headers: Record<string, string | number> = { 'Accept': 'application/json', 'X-CMS-Request': '1' }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  if (opts.cookie) headers.Cookie = opts.cookie
  if (type && data) { headers['Content-Type'] = type; headers['Content-Length'] = data.length }
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS

  return new Promise<DcsnResponse>((resolve, reject) => {
    const isHttps = url.protocol === 'https:'
    let settled = false
    const fail = (e: DcsnHttpError) => { if (!settled) { settled = true; reject(e) } }
    const req = (isHttps ? httpsRequest : httpRequest)({
      method,
      hostname: url.hostname.replace(/^\[|\]$/g, ''),
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      headers,
      lookup: publicOnlyLookup as never,
      // 不共用 globalAgent 的 keep-alive 連線池：每個請求都重新經過 publicOnlyLookup（跟 figmaCapture/images.ts 一致）
      agent: false,
    }, (res) => {
      const status = res.statusCode ?? 0
      if (status >= 300 && status < 400) {
        res.resume()
        fail(new DcsnHttpError('REDIRECT'))
        req.destroy()
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > MAX_BYTES) {
          fail(new DcsnHttpError('TOO_LARGE'))
          req.destroy()
          return
        }
        chunks.push(c)
      })
      res.on('end', () => {
        if (settled) return
        settled = true
        const text = Buffer.concat(chunks).toString('utf8')
        let json: unknown = null
        try { json = JSON.parse(text) } catch { /* 非 JSON 回應 */ }
        const sc = res.headers['set-cookie']
        resolve({ status, json, text, ...(sc?.length ? { setCookies: sc } : {}) })
      })
      res.on('error', () => fail(new DcsnHttpError('NETWORK')))
    })
    // 整體逾時（不只閒置逾時），連線後慢慢吐資料也會被切斷
    const timer = setTimeout(() => { fail(new DcsnHttpError('TIMEOUT')); req.destroy() }, timeoutMs)
    req.on('close', () => clearTimeout(timer))
    req.on('error', (e: NodeJS.ErrnoException) => {
      if (e.message === 'BLOCKED_URL' || e.code === 'EBLOCKED') fail(new DcsnHttpError('BLOCKED_URL'))
      else fail(new DcsnHttpError('NETWORK'))
    })
    if (data) req.write(data)
    req.end()
  })
}

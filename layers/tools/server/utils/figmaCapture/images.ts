// 擷取圖片下載：SSRF 檢查（含每一跳轉址）、總量上限、magic bytes 判斷型別。
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import { join } from 'node:path'
import type { ImageAsset } from '~~/layers/tools/shared/figma-capture/types'
import { assertPublicUrl, defaultLookup, isBlockedAddress, privateAllowed, type HostLookup } from './ssrf'

export interface DownloadOpts {
  maxTotalBytes?: number
  lookup?: HostLookup
  /** 測試專用：實際連線到此 host，Host header / SNI 仍用原網址。不會略過 assertPublicUrl；production 一律忽略。 */
  connectOverride?: { host: string }
  concurrency?: number
  /** 單張圖片逾時 */
  timeoutMs?: number
  /** 整個下載階段共用的期限；時間到還沒完成（含還沒開始）的都算 TIMEOUT */
  deadlineMs?: number
  /** 去重後最多下載幾個網址；超過的標成 TOO_MANY_IMAGES */
  maxImages?: number
}

export const MAX_IMAGES_PER_CAPTURE = 1500
export const IMAGE_PHASE_DEADLINE_MS = 120_000

const MAX_REDIRECTS = 5
const KNOWN_ERRORS = new Set(['BLOCKED_URL', 'TOTAL_LIMIT', 'TIMEOUT', 'TOO_MANY_REDIRECTS', 'UNSUPPORTED_URL', 'INVALID_DATA_URL', 'TOO_MANY_IMAGES'])

export function sniffContentType(b: Buffer): string | undefined {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 4 && b.toString('latin1', 0, 4) === 'GIF8') return 'image/gif'
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp') {
    const brand = b.toString('latin1', 8, 12)
    if (brand === 'avif' || brand === 'avis') return 'image/avif'
  }
  const head = b.toString('utf8', 0, Math.min(b.length, 1024)).replace(/^﻿/, '').trimStart()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml'
  return undefined
}

function pickContentType(header: string | undefined, body: Buffer): string {
  const h = header?.split(';')[0]?.trim().toLowerCase()
  if (h && h.startsWith('image/')) return h
  return sniffContentType(body) ?? h ?? 'application/octet-stream'
}

class Budget {
  used = 0
  constructor(readonly max: number) {}
  get remaining() { return this.max - this.used }
  /** 預留 n bytes；超過上限回傳 false（不扣）。 */
  reserve(n: number) {
    if (this.used + n > this.max) return false
    this.used += n
    return true
  }
  refund(n: number) { this.used -= n }
}

/** 連線當下再驗一次實際解析到的位址（防 DNS rebinding），並連到驗過的那個 IP。 */
function guardedLookup(lookup: HostLookup) {
  return (hostname: string, options: any, cb: (...a: any[]) => void) => {
    lookup(hostname).then((ips) => {
      if (!privateAllowed() && (!ips.length || ips.some(isBlockedAddress))) return cb(new Error('BLOCKED_URL'))
      if (options?.all) return cb(null, ips.map(address => ({ address, family: address.includes(':') ? 6 : 4 })))
      cb(null, ips[0], ips[0]!.includes(':') ? 6 : 4)
    }, (e: Error) => cb(e))
  }
}

function fetchOnce(url: URL, o: { lookup: HostLookup; override?: { host: string }; signal: AbortSignal; budget: Budget; used: { n: number } }) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const isHttps = url.protocol === 'https:'
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    const reqOpts: https.RequestOptions = {
      method: 'GET',
      host: o.override?.host ?? hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      headers: { host: url.host, accept: 'image/*,*/*;q=0.8', 'user-agent': 'Mozilla/5.0 (compatible; ESConsoleFigmaCapture/1)' },
      signal: o.signal,
      agent: false,
    }
    if (isHttps && !isIP(hostname)) reqOpts.servername = hostname
    if (!o.override) reqOpts.lookup = guardedLookup(o.lookup) as any
    const req = (isHttps ? https : http).request(reqOpts, (res) => {
      const status = res.statusCode || 0
      if (status >= 300 && status < 400) { res.resume(); return resolve({ status, headers: res.headers, body: Buffer.alloc(0) }) }
      if (status < 200 || status >= 300) { res.resume(); return reject(new Error(`HTTP_${status}`)) }
      const len = Number(res.headers['content-length'])
      if (Number.isFinite(len) && len > o.budget.remaining) { res.destroy(); return reject(new Error('TOTAL_LIMIT')) }
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => {
        if (!o.budget.reserve(c.length)) { res.destroy(); return reject(new Error('TOTAL_LIMIT')) }
        o.used.n += c.length
        chunks.push(c)
      })
      res.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }))
      res.on('error', reject)
      res.on('aborted', () => reject(new Error('FETCH_FAILED')))
    })
    req.on('error', reject)
    req.end()
  })
}

function parseDataUrl(raw: string): { contentType: string; body: Buffer } {
  const comma = raw.indexOf(',')
  if (comma < 0) throw new Error('INVALID_DATA_URL')
  const meta = raw.slice(5, comma)
  const payload = raw.slice(comma + 1)
  const parts = meta.split(';')
  const base64 = parts.some(p => p.trim().toLowerCase() === 'base64')
  const mime = parts[0]?.trim().toLowerCase() || ''
  try {
    const body = base64 ? Buffer.from(decodeURIComponent(payload), 'base64') : Buffer.from(decodeURIComponent(payload), 'utf8')
    return { contentType: mime, body }
  } catch { throw new Error('INVALID_DATA_URL') }
}

export async function downloadImages(urls: Record<string, string>, dir: string, opts: DownloadOpts = {}) {
  const lookup = opts.lookup ?? defaultLookup
  const budget = new Budget(opts.maxTotalBytes ?? 200 * 1024 * 1024)
  const timeoutMs = opts.timeoutMs ?? 15_000
  const maxImages = opts.maxImages ?? MAX_IMAGES_PER_CAPTURE
  const override = process.env.NODE_ENV === 'production' ? undefined : opts.connectOverride
  const keyToImageId: Record<string, string> = {}
  const assets: Record<string, ImageAsset> = {}
  const byId = new Map<string, string>()   // imageId → url（去重）
  for (const [key, url] of Object.entries(urls)) {
    const id = createHash('sha1').update(url).digest('hex').slice(0, 16)
    keyToImageId[key] = id
    byId.set(id, url)
  }
  await mkdir(dir, { recursive: true })

  const phase = new AbortController()
  const phaseTimer = setTimeout(() => phase.abort(), opts.deadlineMs ?? IMAGE_PHASE_DEADLINE_MS)

  async function one(imageId: string, url: string) {
    const fail = (error: string) => { assets[imageId] = { imageId, url, contentType: '', bytes: 0, ok: false, error } }
    if (phase.signal.aborted) return fail('TIMEOUT')
    const used = { n: 0 }
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    const onPhaseAbort = () => ctrl.abort()
    phase.signal.addEventListener('abort', onPhaseAbort, { once: true })
    // DNS 查詢等步驟不吃 signal：abort 時直接放棄這張，不等它回來
    const aborted = new Promise<never>((_, reject) => {
      ctrl.signal.addEventListener('abort', () => reject(new Error('TIMEOUT')), { once: true })
    })
    aborted.catch(() => {})
    try {
      await Promise.race([fetchBody(), aborted]).then(async ({ body, header }) => {
        await writeFile(join(dir, imageId), body)
        assets[imageId] = { imageId, url, contentType: pickContentType(header, body), bytes: body.length, ok: true }
      })
    } catch (e: any) {
      budget.refund(used.n)
      used.n = 0
      const msg = String(e?.message || '')
      if (ctrl.signal.aborted) fail('TIMEOUT')
      else if (KNOWN_ERRORS.has(msg) || /^HTTP_\d+$/.test(msg)) fail(msg)
      else fail('FETCH_FAILED')
    } finally {
      clearTimeout(timer)
      phase.signal.removeEventListener('abort', onPhaseAbort)
    }

    async function fetchBody(): Promise<{ body: Buffer; header: string | undefined }> {
      let body: Buffer
      let header: string | undefined
      if (/^data:/i.test(url)) {
        const d = parseDataUrl(url)
        if (!budget.reserve(d.body.length)) throw new Error('TOTAL_LIMIT')
        used.n = d.body.length
        body = d.body
        header = d.contentType
      } else if (/^https?:/i.test(url)) {
        if (budget.remaining <= 0) throw new Error('TOTAL_LIMIT')
        let cur = url
        let res: Awaited<ReturnType<typeof fetchOnce>> | undefined
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
          const u = await assertPublicUrl(cur, lookup)
          res = await fetchOnce(u, { lookup, override, signal: ctrl.signal, budget, used })
          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.location
            if (!loc) throw new Error('HTTP_' + res.status)
            if (hop === MAX_REDIRECTS) throw new Error('TOO_MANY_REDIRECTS')
            try { cur = new URL(loc, u).href } catch { throw new Error('BLOCKED_URL') }
            continue
          }
          break
        }
        if (!res) throw new Error('FETCH_FAILED')
        body = res.body
        header = res.headers['content-type']
      } else {
        throw new Error('UNSUPPORTED_URL')
      }
      return { body, header }
    }
  }

  const all = [...byId.entries()]
  for (const [imageId, url] of all.slice(maxImages)) {
    assets[imageId] = { imageId, url, contentType: '', bytes: 0, ok: false, error: 'TOO_MANY_IMAGES' }
  }
  const queue = all.slice(0, maxImages)
  const workers = Array.from({ length: Math.min(opts.concurrency ?? 4, queue.length) }, async () => {
    for (let item = queue.shift(); item; item = queue.shift()) await one(item[0], item[1])
  })
  try {
    await Promise.all(workers)
  } finally {
    clearTimeout(phaseTimer)
  }
  return { keyToImageId, assets }
}

// 檢查一個網站：GET、跟轉址、量時間、看憑證。規則照 studio-core 的 healthChecker，
// 差別：對外連線經過 SSRF 防護、錯誤碼看 Node 的 error code（過期憑證才分得出來）、單站合計最多 60 秒。
import { promises as dns } from 'node:dns'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { TLSSocket } from 'node:tls'
import type { CheckErrorCode, CheckResult, MonitorStatus } from '../../shared/types'
import { assertPublicUrl, publicOnlyLookup, type HostLookup } from '../../../tools/server/utils/ssrf'

export const IDLE_TIMEOUT_MS = 10_000
export const TOTAL_TIMEOUT_MS = 60_000
export const MAX_REDIRECTS = 5
const MAX_BODY_BYTES = 64 * 1024
const USER_AGENT = 'SS-Console-Uptime-Bot/1.0 (+contact@e-s.tw)'
const DAY_MS = 86_400_000

export interface PageResponse {
  status: number
  location?: string
  server?: string
  body: string
  cert?: { issuer?: string; expiresAt?: Date }
}
export type PageRequest = (url: URL, limits: { idleMs: number; totalMs: number }) => Promise<PageResponse>
export interface CheckDeps { request?: PageRequest; lookup?: HostLookup; now?: () => number; idleMs?: number; totalMs?: number }

export function classify(r: { httpStatus: number; responseMs: number; redirectCount: number; tlsDaysUntilExpiry?: number }): MonitorStatus {
  if (r.httpStatus < 200 || r.httpStatus >= 400) return 'down'
  if ((r.tlsDaysUntilExpiry !== undefined && r.tlsDaysUntilExpiry < 30) || r.responseMs > 3000 || r.redirectCount >= 3) return 'warning'
  return 'up'
}

export function errorCodeOf(e: unknown): CheckErrorCode {
  const { code = '', message = '' } = (e ?? {}) as { code?: string; message?: string }
  if (code === 'EBLOCKED' || message === 'BLOCKED_URL') return 'BLOCKED_URL'
  if (message === 'TIMEOUT' || code === 'ETIMEDOUT') return 'TIMEOUT'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENODATA') return 'DNS_FAIL'
  if (code === 'ECONNREFUSED') return 'CONN_REFUSED'
  if (/CERT|SELF_SIGNED|UNABLE_TO_|^ERR_TLS|^ERR_SSL|^EPROTO$/.test(code)) return 'TLS_INVALID'
  return 'NETWORK_ERROR'
}

export function titleOf(html: string): string | undefined {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  return m?.[1]?.trim().replace(/\s+/g, ' ').slice(0, 200) || undefined
}

/** 不快取：DNS 剛改完時，監測要看到現在的結果。 */
const freshLookup: HostLookup = async host => (await dns.lookup(host, { all: true })).map(r => r.address)

/** assertPublicUrl 把「查不到」和「指向內網」都丟成 BLOCKED_URL，這裡把 DNS 的錯誤還原。 */
export async function assertCheckable(raw: string, lookup: HostLookup = freshLookup): Promise<URL> {
  let dnsError: unknown
  try {
    return await assertPublicUrl(raw, async (host) => {
      try { return await lookup(host) }
      catch (e) { dnsError = e; throw e }
    })
  }
  catch (e) { throw dnsError ?? e }
}

export const requestPage: PageRequest = (url, { idleMs, totalMs }) => new Promise((resolve, reject) => {
  const isHttps = url.protocol === 'https:'
  const req = (isHttps ? httpsRequest : httpRequest)({
    method: 'GET',
    hostname: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port || (isHttps ? 443 : 80),
    path: url.pathname + url.search,
    headers: { 'User-Agent': USER_AGENT, 'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8' },
    timeout: idleMs,
    lookup: publicOnlyLookup as never,
    agent: false, // 每次都重新連線，才會重新驗位址與憑證
  }, (res) => {
    // 內文讀完後 socket 可能已經關閉，憑證要先拿
    const peer = isHttps ? (res.socket as TLSSocket).getPeerCertificate?.() : undefined
    const cert = peer && Object.keys(peer).length
      ? { issuer: String(peer.issuer?.O || peer.issuer?.CN || '') || undefined, expiresAt: peer.valid_to ? new Date(peer.valid_to) : undefined }
      : undefined
    const chunks: Buffer[] = []
    let size = 0
    res.on('data', (c: Buffer) => {
      if (size < MAX_BODY_BYTES) chunks.push(c.subarray(0, MAX_BODY_BYTES - size))
      size += c.length
    })
    res.on('end', () => {
      const server = res.headers.server as string | string[] | undefined
      resolve({ status: res.statusCode ?? 0, location: res.headers.location, server: server?.toString(), body: Buffer.concat(chunks).toString('utf8'), cert })
    })
    res.on('error', reject)
  })
  const total = setTimeout(() => req.destroy(new Error('TIMEOUT')), totalMs)
  req.on('timeout', () => req.destroy(new Error('TIMEOUT')))
  // 有些回應（例如 101）Node 只會觸發 close，不 reject 就永遠等不到結果；已經有結果時 reject 不會有作用
  req.on('close', () => { clearTimeout(total); reject(new Error('CLOSED')) })
  req.on('error', reject)
  req.end()
})

export async function checkSite(rawUrl: string, deps: CheckDeps = {}): Promise<CheckResult> {
  const now = deps.now ?? Date.now
  const request = deps.request ?? requestPage
  const idleMs = deps.idleMs ?? IDLE_TIMEOUT_MS
  const totalMs = deps.totalMs ?? TOTAL_TIMEOUT_MS
  const start = now()
  let current = rawUrl.trim()
  let redirectCount = 0
  let res: PageResponse
  let timer: ReturnType<typeof setTimeout> | undefined
  // 最外層的總時限：DNS 或任何沒料到的卡住都不能拖住整輪排程
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('TIMEOUT')), totalMs) })
  deadline.catch(() => {})
  try {
    for (;;) {
      const url = await Promise.race([assertCheckable(current, deps.lookup), deadline])
      const left = totalMs - (now() - start)
      if (left <= 0) throw new Error('TIMEOUT')
      res = await Promise.race([request(url, { idleMs, totalMs: left }), deadline])
      if (res.status < 300 || res.status >= 400 || !res.location || redirectCount >= MAX_REDIRECTS) break
      redirectCount++
      const next = new URL(res.location, url)
      current = next.toString()
      if (!/^https?:$/.test(next.protocol)) throw new Error('BAD_REDIRECT')
    }
  }
  catch (e) {
    return { status: 'down', httpStatus: 0, responseMs: now() - start, redirectCount, finalUrl: current, error: errorCodeOf(e) }
  }
  finally { clearTimeout(timer) }
  const responseMs = now() - start
  const expiresAt = res.cert?.expiresAt
  const tlsDaysUntilExpiry = expiresAt && !Number.isNaN(expiresAt.getTime()) ? Math.floor((expiresAt.getTime() - now()) / DAY_MS) : undefined
  const base = { httpStatus: res.status, responseMs, redirectCount, tlsDaysUntilExpiry }
  return {
    ...base,
    status: classify(base),
    finalUrl: current,
    tlsIssuer: res.cert?.issuer,
    tlsExpiresAt: tlsDaysUntilExpiry === undefined ? undefined : expiresAt,
    server: res.server?.slice(0, 200),
    title: titleOf(res.body),
  }
}

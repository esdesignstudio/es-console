// SSRF 防護（移植自 studio-core 網頁轉 Figma）：工具只准連公開網路，擋掉內網 / loopback / link-local / metadata 位址。
import { promises as dns } from 'node:dns'
import { isIP } from 'node:net'

export type HostLookup = (host: string) => Promise<string[]>

const CACHE_TTL_MS = 5 * 60 * 1000
const dnsCache = new Map<string, { ips: string[]; expires: number }>()

/** 預設 lookup：dns.lookup(all)，以 hostname 快取 5 分鐘。 */
export const defaultLookup: HostLookup = async (host) => {
  const now = Date.now()
  const hit = dnsCache.get(host)
  if (hit && hit.expires > now) return hit.ips
  const res = await dns.lookup(host, { all: true })
  const ips = res.map(r => r.address)
  dnsCache.set(host, { ips, expires: now + CACHE_TTL_MS })
  return ips
}

/** 只給本機開發測自己的 localhost 頁面用（TOOLS_ALLOW_PRIVATE=1）；production 一律檢查。 */
export function privateAllowed(): boolean {
  return process.env.TOOLS_ALLOW_PRIVATE === '1' && process.env.NODE_ENV !== 'production'
}

function parseV4(ip: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!m) return null
  const o = m.slice(1).map(Number)
  return o.every(n => n <= 255) ? o : null
}

function blockedV4(o: number[]): boolean {
  const [a, b, c] = o as [number, number, number, number]
  return a === 0 || a === 10 || a === 127
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 0 && c === 0)     // 192.0.0.0/24 IETF 協定保留
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19)) // 198.18.0.0/15 效能測試網段
    || a >= 224   // 224/4 多播 + 240/4 保留（含廣播）
}

function parseV6(raw: string): number[] | null {
  let ip = raw.split('%')[0] || ''
  if (ip.includes('.')) {   // 尾端內嵌 IPv4（::ffff:1.2.3.4）
    const i = ip.lastIndexOf(':')
    const v4 = parseV4(ip.slice(i + 1))
    if (!v4) return null
    const hex = (x: number, y: number) => ((x << 8) | y).toString(16)
    ip = `${ip.slice(0, i + 1)}${hex(v4[0]!, v4[1]!)}:${hex(v4[2]!, v4[3]!)}`
  }
  const halves = ip.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - head.length - tail.length
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail]
  const bytes: number[] = []
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null
    const n = parseInt(g, 16)
    bytes.push(n >> 8, n & 0xff)
  }
  return bytes.length === 16 ? bytes : null
}

/** 無法解析的字串一律視為被擋（fail closed）。 */
export function isBlockedAddress(ip: string): boolean {
  const v4 = parseV4(ip)
  if (v4) return blockedV4(v4)
  const b = parseV6(ip)
  if (!b) return true
  const first12Zero = b.slice(0, 12).every(x => x === 0)
  const tailV4 = b.slice(12)
  if (first12Zero) return tailV4.slice(0, 3).every(x => x === 0) && tailV4[3]! <= 1 ? true : blockedV4(tailV4)   // ::、::1、::a.b.c.d
  const mapped = b.slice(0, 10).every(x => x === 0) && b[10] === 0xff && b[11] === 0xff
  if (mapped) return blockedV4(tailV4)
  const nat64 = b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every(x => x === 0)
  if (nat64) return blockedV4(tailV4)
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b[4] === 0 && b[5] === 1) return true   // 64:ff9b:1::/48 本地 NAT64
  if (b[0] === 0x20 && b[1] === 0x02) return blockedV4(b.slice(2, 6))   // 2002::/16 6to4：第 2–5 byte 是內嵌 IPv4
  if ((b[0]! & 0xfe) === 0xfc) return true                       // fc00::/7
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return true      // fe80::/10
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0xc0) return true      // fec0::/10 site-local
  if (b[0] === 0xff) return true                                 // ff00::/8 多播
  return false
}

export async function assertPublicUrl(raw: string, lookup?: HostLookup): Promise<URL> {
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('BLOCKED_URL') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('BLOCKED_URL')
  if (url.username || url.password) throw new Error('BLOCKED_URL')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host) throw new Error('BLOCKED_URL')
  // .invalid（RFC 6761，上傳 HTML 的保留網址用）不交給 DNS，ALLOW_PRIVATE 也不放行
  if (/(^|\.)invalid\.?$/i.test(host)) throw new Error('BLOCKED_URL')
  if (privateAllowed()) return url
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw new Error('BLOCKED_URL')
    return url
  }
  let ips: string[]
  try { ips = await (lookup ?? defaultLookup)(host) } catch { throw new Error('BLOCKED_URL') }
  if (!ips.length || ips.some(isBlockedAddress)) throw new Error('BLOCKED_URL')
  return url
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address?: string | { address: string; family: number }[], family?: number) => void

/**
 * 給 http(s).request 的 `lookup` 選項：連線當下解析出的位址也要是公開的。
 * assertPublicUrl 只在送出前檢查一次；這裡擋掉「檢查完才改 DNS」的 rebinding。
 * IP 字面值的主機 Node 不會呼叫 lookup，所以送出前仍要先跑 assertPublicUrl。
 */
export function publicOnlyLookup(hostname: string, options: { all?: boolean; family?: number } | number, callback: LookupCallback): void {
  const opts = typeof options === 'number' ? { family: options } : (options ?? {})
  dns.lookup(hostname, { all: true, family: opts.family || 0 }).then((addrs) => {
    if (!addrs.length) throw Object.assign(new Error('BLOCKED_URL'), { code: 'ENOTFOUND' })
    if (!privateAllowed() && addrs.some(a => isBlockedAddress(a.address))) throw Object.assign(new Error('BLOCKED_URL'), { code: 'EBLOCKED' })
    if (opts.all) callback(null, addrs)
    else callback(null, addrs[0]!.address, addrs[0]!.family)
  }).catch((e: NodeJS.ErrnoException) => callback(e))
}

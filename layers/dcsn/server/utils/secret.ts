/**
 * 臘腸狗 MCP 的加解密與 token 工具。
 *  - 專用帳號密碼用 AES-256-GCM 加密後才進 DB，金鑰只放 runtimeConfig（`NUXT_DCSN_SECRET_KEY`）。
 *  - OAuth token / 授權碼只存 sha256 雜湊，明文只在發出當下回給呼叫端。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto'

const VERSION = 'v1'
const SHORT_CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

function deriveKey(key: string): Buffer {
  return createHash('sha256').update('es-console:dcsn:v1:' + key).digest()
}

export function encryptSecret(plain: string, key: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', deriveKey(key), iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [VERSION, iv.toString('base64url'), tag.toString('base64url'), data.toString('base64url')].join('.')
}

export function decryptSecret(blob: string, key: string): string {
  try {
    const parts = String(blob).split('.')
    if (parts.length !== 4 || parts[0] !== VERSION) throw new Error('bad format')
    const iv = Buffer.from(parts[1]!, 'base64url')
    const tag = Buffer.from(parts[2]!, 'base64url')
    const data = Buffer.from(parts[3]!, 'base64url')
    if (iv.length !== 12 || tag.length !== 16) throw new Error('bad length')
    const decipher = createDecipheriv('aes-256-gcm', deriveKey(key), iv, { authTagLength: 16 })
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    throw new Error('DECRYPT_FAILED')
  }
}

/** 讀加密金鑰；寫法同 `pluginSecret()`：正式環境缺少或太短就 500，dev 用固定值。 */
export function dcsnSecretKey(): string {
  const s = String(useRuntimeConfig().dcsnSecretKey || '')
  if (s.length >= 32) return s
  if (import.meta.dev) return 'dev-only-dcsn-secret-key-not-for-production'
  console.error('[es-console] NUXT_DCSN_SECRET_KEY 未設定或少於 32 字元')
  throw createError({ statusCode: 500, statusMessage: 'Server misconfigured' })
}

/** 不透明 token：`<prefix>_<32 bytes base64url>`。 */
export function newOpaqueToken(prefix: 'dat' | 'drt' | 'dcode'): string {
  return `${prefix}_${randomBytes(32).toString('base64url')}`
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const src = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(src).sort()) out[k] = canonical(src[k])
    return out
  }
  return value
}

/** 物件鍵排序後的 JSON 取 sha256 hex，用來比對內容有沒有變。 */
export function stableHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(value)) ?? 'undefined').digest('hex')
}

/** 從不易混淆的字元集取字（`randomInt` 均勻，無取模偏差）。 */
export function shortCode(len: number): string {
  let out = ''
  for (let i = 0; i < len; i++) out += SHORT_CODE_CHARS[randomInt(SHORT_CODE_CHARS.length)]
  return out
}

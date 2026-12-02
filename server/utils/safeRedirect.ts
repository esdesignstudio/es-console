// 登入後的 `return` 路徑：只允許站內路徑（可帶 query、hash），不導回登入相關頁面。
const BASE = 'http://es-console.invalid'

export function safeRedirect(value: unknown, fallback: string = '/'): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return fallback
  // 反斜線（瀏覽器把 `/\host` 當成 `//host`）、空白與控制字元。
  if (/[\\\s\u0000-\u001f\u007f]/.test(value)) return fallback
  let decoded: string
  try {
    decoded = decodeURIComponent(value)
  } catch {
    return fallback
  }
  if (decoded.includes('\\') || decoded.startsWith('//')) return fallback
  let url: URL
  try {
    url = new URL(value, BASE)
  } catch {
    return fallback
  }
  if (url.origin !== BASE) return fallback
  if (url.pathname === '/login-error' || url.pathname.startsWith('/auth/')) return fallback
  return value
}

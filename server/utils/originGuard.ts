// CSRF 防護（純函式，給 server/middleware/01.csrf.ts 用）。
// session cookie 是 SameSite=Lax，但同站（*.e-s.tw）的其他頁面仍可送出帶 cookie 的 POST，所以寫入型 API 要驗來源。
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
// 會寫操作紀錄的 GET：不能被跨站頁面觸發（避免匯出紀錄被灌水）。
const SENSITIVE_GET = new Set(['/api/ai/usage.csv'])
// Figma 外掛的 API：從 Figma 的 iframe 呼叫（Origin 是 'null'），只認 Bearer 外掛 token、不讀 cookie，沒有 CSRF 問題。
const BEARER_ONLY_PREFIX = '/api/figma-plugin/'

export interface OriginCheckInput {
  method: string
  path: string
  origin: string | undefined
  secFetchSite: string | undefined
  /** 對外網址的 origin（publicOrigin，或本機開發時請求自己的 origin）。 */
  expectedOrigin: string
}

export function parseOrigin(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return null
  try {
    const url = new URL(text)
    return /^https?:$/.test(url.protocol) ? url.origin : null
  } catch {
    return null
  }
}

export function isOriginAllowed(i: OriginCheckInput): boolean {
  const pathname = i.path.split(/[?#]/)[0] ?? ''
  if (pathname !== '/api' && !pathname.startsWith('/api/')) return true
  if (pathname.startsWith(BEARER_ONLY_PREFIX)) return true
  const method = i.method.toUpperCase()
  if (SAFE_METHODS.has(method)) {
    if (!SENSITIVE_GET.has(pathname)) return true
    // 瀏覽器一定會帶 Sec-Fetch-Site；沒帶時（非瀏覽器、舊瀏覽器）才看 Origin（有帶就必須相符）。
    if (i.secFetchSite !== undefined) return i.secFetchSite === 'same-origin' || i.secFetchSite === 'none'
    return i.origin === undefined || i.origin === i.expectedOrigin
  }
  // 寫入：Origin 必須等於對外網址（字面 'null' 也不通過）；沒有 Origin 時只收 same-origin。
  if (i.origin !== undefined) return i.origin === i.expectedOrigin
  return i.secFetchSite === 'same-origin'
}

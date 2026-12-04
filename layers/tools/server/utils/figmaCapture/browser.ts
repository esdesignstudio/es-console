// 取得 headless Chromium：正式環境連 sidecar（FIGMA_CAPTURE_BROWSER_WS），本機開發才自己 launch。
import puppeteer, { type Browser } from 'puppeteer-core'

const CONNECT_TIMEOUT_MS = 15_000

/** 超過 ms 就以 TIMEOUT reject（原本的 promise 不會被取消）。 */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('TIMEOUT')), ms)
  })
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer))
}

/** 釋放瀏覽器：自己 launch 的關掉 process，連 sidecar 的只斷線。最多等 5 秒，不會丟例外。 */
export async function releaseBrowser(b: Browser): Promise<void> {
  try {
    const done = b.process() ? b.close() : b.disconnect()
    await withTimeout(Promise.resolve(done), 5000)
  } catch { /* 已斷線或卡住 */ }
}

export interface WindowSize { width: number; height: number }

/**
 * Chrome 啟動參數：
 * - `--block-new-web-contents`：擋掉所有彈出視窗 / window.open（popup 是另一個分頁，沒有我們的 request interception）。
 *   頁內的 PAGE_GUARD_SCRIPT 是第二層。
 * - `--window-size`：讓 Chrome 真實視窗就是目標尺寸。只靠 setViewport 模擬不可靠：遠端連線時模擬偶爾會遺失
 *   （導覽換 renderer process 時），頁面就退回 sidecar 預設的 800 寬視窗，而 puppeteer 以為還是原尺寸。
 */
function launchArgs(size?: WindowSize): string[] {
  return ['--block-new-web-contents', ...(size ? [`--window-size=${size.width},${size.height}`] : [])]
}

/** 在 sidecar 網址加上 browserless 的 launch 參數（每筆連線各自帶，見 launchArgs）。 */
export function browserEndpoint(ws: string, size?: WindowSize): string {
  const launch = encodeURIComponent(JSON.stringify({ args: launchArgs(size) }))
  return `${ws}${ws.includes('?') ? '&' : '?'}launch=${launch}`
}

async function openBrowser(size?: WindowSize): Promise<Browser> {
  const ws = String(useRuntimeConfig().figmaCaptureBrowserWs || '')
  if (ws) {
    // defaultViewport: null → puppeteer 不替新分頁套 800×600，只有我們自己的 setViewport
    const connecting = puppeteer.connect({ browserWSEndpoint: browserEndpoint(ws, size), defaultViewport: null })
    try {
      return await withTimeout(connecting, CONNECT_TIMEOUT_MS)
    } catch (e) {
      connecting.then(b => b.disconnect(), () => {}).catch(() => {})
      if ((e as Error)?.message === 'TIMEOUT') throw new Error('連線擷取用瀏覽器逾時（15 秒）')
      throw e
    }
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('未設定 FIGMA_CAPTURE_BROWSER_WS，無法連到擷取用瀏覽器')
  }
  // 只給本機開發：完整版 puppeteer 自帶 Chromium。模組名放變數裡，Nitro 就不會把它打包進 .output
  const name = 'puppeteer'
  const full = await import(/* @vite-ignore */ name) as { default: { launch: (o: object) => Promise<unknown> } }
  return await full.default.launch({ headless: true, args: launchArgs(size), defaultViewport: null }) as Browser
}

/**
 * 每筆擷取各自連線、結束就斷線（不跨工作共用連線）：
 * browserless 的 TIMEOUT 是以單一連線計時，共用連線會讓後面的工作被前面累積的時間踢掉。
 */
export async function withBrowser<T>(fn: (b: Browser) => Promise<T>, size?: WindowSize): Promise<T> {
  const b = await openBrowser(size)
  try {
    return await fn(b)
  } finally {
    await releaseBrowser(b)
  }
}

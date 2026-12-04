/// <reference lib="dom" />
// 擷取執行器：每個寬度開一個 browser context 擷取節點樹與截圖，再下載圖片、寫檔、更新紀錄。
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Browser, BrowserContext, HTTPRequest, Page } from 'puppeteer-core'
import type { UploadKind } from '~~/layers/tools/shared/figma-capture/uploadGroups'
import { CAPTURE_SCHEMA_VERSION, type CaptureDoc, type FontUse, type ImageAsset, type RawNode, type ViewportCapture, type ViewportKey } from '~~/layers/tools/shared/figma-capture/types'
import FigmaCapture from '../../models/FigmaCapture'
import { releaseBrowser, withBrowser, withTimeout } from './browser'
import { collectKeyframesInPage, collectMotionInPage, extractInPage, freezeAnimationsInPage, OVERFLOW_IMAGE_KEY } from './extract.inpage'
import { downloadImages, IMAGE_PHASE_DEADLINE_MS, MAX_IMAGES_PER_CAPTURE, type DownloadOpts } from './images'
import { assertPublicUrl, type HostLookup } from './ssrf'
import { detectDesignWidth } from './designWidth'
import { measureHover } from './hover'
import { captureDir, removeCapture, screenshotPath, sourcePath, writeCaptureDoc } from './storage'

export { OVERFLOW_IMAGE_KEY }

const VIEWPORTS: Record<ViewportKey, { width: number; height: number; deviceScaleFactor: number; isMobile: boolean; hasTouch: boolean }> = {
  desktop: { width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  mobile: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
}
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const VIEWPORT_TIMEOUT_MS = 60_000
const HOVER_BUDGET_MS = 20_000
const HOVER_TAIL_MS = 3_000   // hover 在截圖之後才量：從 VIEWPORT_TIMEOUT_MS 剩下的時間扣掉這段，留給收尾
const NETWORK_IDLE_MS = 500
const NETWORK_IDLE_TIMEOUT_MS = 10_000
const SCROLL_INTERVAL_MS = 150
const SCROLL_MAX_MS = 20_000
const SCROLL_MAX_PX = 30_000
const SETTLE_MS = 1000
const MAX_SCREENSHOT_HEIGHT = 15_000
const CONTEXT_OPEN_TIMEOUT_MS = 15_000
const CONTEXT_CLOSE_TIMEOUT_MS = 10_000
const MAX_INLINE_SVG_BYTES = 1024 * 1024
/** 每個 viewport 最多截幾張元素截圖（iframe / 無 poster 的 video）；其餘當缺圖 */
export const MAX_ELEMENT_SHOTS = 50
/** 圖片下載 + 元素截圖合計的總量上限 */
const MAX_TOTAL_IMAGE_BYTES = 200 * 1024 * 1024
/**
 * 每個頁面導覽前注入（所有 frame）：
 * - Nitro 正式 bundle 可能把函式包成 __name(fn, 'x')；序列化進頁面的函式需要這個全域。
 * - request interception 看不到 service worker / WebSocket / WebRTC 的連線，直接停用，避免繞過 SSRF 檢查。
 * - 彈出視窗是另一個分頁、沒有 interception：window.open 一律回傳 null，開新視窗的連結點擊與表單送出取消；
 *   仍漏出去的 popup 由 openCapturePage 立刻關掉。
 */
export const PAGE_GUARD_SCRIPT = `globalThis.__name = globalThis.__name || ((f) => f);
(() => {
  // 用不可重新定義的 accessor 鎖住：頁面程式（多半是 strict mode）賦值時靜默略過、不丟例外，也換不掉
  const lock = (obj, name, value) => {
    try { Object.defineProperty(obj, name, { get: () => value, set: () => {}, configurable: false, enumerable: false }) } catch (e) {}
  };
  const deny = (name) => lock(globalThis, name, function () { throw new Error(name + ' is disabled during capture') });
  ['WebSocket', 'RTCPeerConnection', 'webkitRTCPeerConnection'].forEach(deny);
  lock(globalThis, 'open', function () { return null });
  // 會開新視窗的連結點擊 / 表單送出直接取消（target=_blank、具名視窗、Ctrl/⌘/Shift/中鍵點擊）
  const newWindow = (t) => { t = String(t || '').toLowerCase(); return t !== '' && t !== '_self' && t !== '_parent' && t !== '_top' };
  const baseTarget = () => { const b = document.querySelector('base[target]'); return b ? b.getAttribute('target') : '' };
  const onClick = (e) => {
    const path = e.composedPath ? e.composedPath() : [];
    const a = path.find((n) => n && (n.localName === 'a' || n.localName === 'area') && n.hasAttribute && n.hasAttribute('href'));
    if (!a) return;
    if (e.type === 'auxclick' || e.ctrlKey || e.metaKey || e.shiftKey || newWindow(a.getAttribute('target') || baseTarget())) e.preventDefault();
  };
  try {
    window.addEventListener('click', onClick, true);
    window.addEventListener('auxclick', onClick, true);
    window.addEventListener('submit', (e) => {
      const f = e.target, s = e.submitter;
      const t = (s && s.getAttribute && s.getAttribute('formtarget')) || (f && f.getAttribute && f.getAttribute('target')) || baseTarget();
      if (newWindow(t)) e.preventDefault();
    }, true);
    const submit = HTMLFormElement.prototype.submit;
    lock(HTMLFormElement.prototype, 'submit', function () { if (!newWindow(this.getAttribute('target') || baseTarget())) return submit.call(this) });
  } catch (e) {}
  try {
    if (typeof ServiceWorkerContainer !== 'undefined') {
      lock(ServiceWorkerContainer.prototype, 'register', function () { return Promise.reject(new Error('serviceWorker is disabled during capture')) })
    }
  } catch (e) {}
  // WebGL 預設畫完就清掉 drawing buffer，toDataURL 會拿到空白；擷取時強制保留，canvas 主視覺才讀得到
  try {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, attrs) {
      if (typeof type === 'string' && type.indexOf('webgl') === 0) attrs = Object.assign({}, attrs, { preserveDrawingBuffer: true });
      return getContext.call(this, type, attrs);
    };
  } catch (e) {}
})();`

const ERROR_TEXT: Record<string, string> = {
  BLOCKED_URL: '網址指向內部網路或不允許的位址，無法擷取',
  TIMEOUT: '頁面載入或擷取超過 60 秒',
  NAVIGATION_FAILED: '無法開啟頁面（連線失敗或網址無效）',
  CAPTURE_FAILED: '擷取頁面內容時發生錯誤',
  VIEWPORT_MISMATCH: '瀏覽器視窗寬度和設定不符，重試後仍失敗',
  UPLOAD_OPEN_FAILED: '無法開啟上傳的 HTML',
}

/**
 * 上傳的 HTML 用這個保留網址載入：`${UPLOAD_ORIGIN}/<viewport>.html` 由 request interception 直接回應內容。
 * `.invalid`（RFC 6761）不會被解析；interception 在 SSRF 檢查之前就攔下，從不放行連出去。
 */
export const UPLOAD_ORIGIN = 'https://upload.figma-capture.invalid'

const META_RE = /<meta\b[^>]*>/gi
const ATTR_RE = /([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi

/** 第一個 `<meta name="viewport">` 的 content；沒有 → null。 */
export function viewportMetaContent(html: string): string | null {
  for (const tag of html.match(META_RE) ?? []) {
    const attrs: Record<string, string> = {}
    for (const m of tag.matchAll(ATTR_RE)) attrs[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? ''
    if (attrs.name?.trim().toLowerCase() === 'viewport') return attrs.content ?? ''
  }
  return null
}

/**
 * 沒有 viewport meta 的上傳稿補一個 `width=device-width`：手機模擬（isMobile）下沒有 meta 的頁面
 * 會以 980 寬排版，跟設計寬度不符。插在 `<head>` 後（沒有就放在 doctype 後），不影響 standards mode。
 */
function withViewportMeta(html: string): string {
  if (viewportMetaContent(html) !== null) return html
  const meta = '<meta name="viewport" content="width=device-width, initial-scale=1">'
  const at = /<head\b[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html)
  if (!at) return meta + html
  const i = at.index + at[0].length
  return html.slice(0, i) + meta + html.slice(i)
}

export interface CaptureViewportOpts {
  /** 測試專用：取代 DNS 查詢 */
  lookup?: HostLookup
  /** 上傳的 HTML；有值時忽略網址，改載入 UPLOAD_ORIGIN 的保留網址 */
  html?: string
  /** 覆寫 VIEWPORTS[vp].width（設計寬度） */
  width?: number
}

export interface ViewportResult {
  viewport: ViewportKey
  capture: ViewportCapture
  imageUrls: Record<string, string>
  screenshot: Buffer
  elementShots: Record<string, Buffer>
  /** 超過 MAX_ELEMENT_SHOTS 而沒截的元素截圖 key */
  skippedShots?: string[]
}

function walk(n: RawNode, fn: (n: RawNode) => void): void {
  fn(n)
  for (const c of n.children) walk(c, fn)
}

function countNodes(root: RawNode): number {
  let n = 0
  walk(root, () => { n++ })
  return n
}

function failedViewport(vp: ViewportKey, error: string, width = VIEWPORTS[vp].width): Omit<ViewportResult, 'viewport'> {
  return {
    capture: {
      viewport: vp, width, pageHeight: 0, pageBackground: 'rgb(255, 255, 255)', fonts: [],
      root: { id: 0, tag: 'body', classList: [], path: 'body', rect: { x: 0, y: 0, width, height: 0 }, style: {}, children: [] },
      ok: false, error,
    },
    imageUrls: {},
    screenshot: Buffer.alloc(0),
    elementShots: {},
  }
}

function errorCode(e: unknown, upload: boolean): string {
  const msg = String((e as Error)?.message || e || '')
  if (msg === 'BLOCKED_URL' || msg === 'TIMEOUT' || msg === 'VIEWPORT_MISMATCH') return msg
  if ((e as Error)?.name === 'TimeoutError') return 'TIMEOUT'
  if (/net::ERR_/.test(msg)) return upload ? 'UPLOAD_OPEN_FAILED' : 'NAVIGATION_FAILED'
  return 'CAPTURE_FAILED'
}

export function errorText(code: string | undefined): string {
  return (code && ERROR_TEXT[code]) || ERROR_TEXT.CAPTURE_FAILED!
}

/**
 * 在頁面內執行：每步捲 0.8 倍視窗高、間隔 intervalMs，到底後回到頂端。
 * 無限捲動的頁面不追到底：超過 maxMs 或累計捲動 maxPx 就停。
 */
async function scrollThroughInPage(o: { intervalMs: number; maxMs: number; maxPx: number }): Promise<void> {
  const step = Math.max(1, Math.floor(window.innerHeight * 0.8))
  const start = Date.now()
  let y = 0
  while (Date.now() - start < o.maxMs && y < o.maxPx) {
    const max = document.documentElement.scrollHeight - window.innerHeight
    if (y >= max) break
    y = Math.min(y + step, max)
    window.scrollTo({ top: y, behavior: 'instant' })
    await new Promise(r => setTimeout(r, o.intervalMs))
  }
  window.scrollTo({ top: 0, behavior: 'instant' })
}

/** `.invalid` 網域（含結尾的點）；這些網址絕不交給 DNS。 */
function isInvalidTld(u: string): boolean {
  try { return /(^|\.)invalid\.?$/i.test(new URL(u).hostname) } catch { return false }
}

/**
 * 開新分頁、套用 viewport 設定（寬度可覆寫）與網路防護，導覽到網址或上傳的 HTML。
 * 網路防護：保留網址只回應主框架導覽 `${UPLOAD_ORIGIN}/<vp>.html`（且有 html），其他 `.invalid` 一律 abort；
 * 這個判斷在 assertPublicUrl 之前，`.invalid` 不會被查 DNS、也不會 continue。其餘 http(s) 都過 SSRF 檢查。
 * 主網址被擋時丟 BLOCKED_URL。
 */
export async function openCapturePage(context: BrowserContext, url: string, vp: ViewportKey, opts: CaptureViewportOpts): Promise<{ page: Page; width: number }> {
  const page = await context.newPage()
  page.on('popup', p => { p?.close().catch(() => {}) })
  await page.evaluateOnNewDocument(PAGE_GUARD_SCRIPT)
  await page.setBypassServiceWorker(true)
  const { height, deviceScaleFactor, isMobile, hasTouch } = VIEWPORTS[vp]
  const width = opts.width ?? VIEWPORTS[vp].width
  if (isMobile) await page.setUserAgent(IPHONE_UA)
  await page.setViewport({ width, height, deviceScaleFactor, isMobile, hasTouch })

  const uploadUrl = `${UPLOAD_ORIGIN}/${vp}.html`
  const target = opts.html !== undefined ? uploadUrl : url
  const body = opts.html !== undefined ? withViewportMeta(opts.html) : ''
  let mainBlocked = false
  await page.setRequestInterception(true)
  page.on('request', (req: HTTPRequest) => {
    const isMain = req.isNavigationRequest() && req.frame() === page.mainFrame()
    const block = () => {
      if (isMain) mainBlocked = true
      req.abort('blockedbyclient').catch(() => {})
    }
    const u = req.url()
    if (/^(data|blob|about):/i.test(u)) { req.continue().catch(() => {}); return }
    if (isInvalidTld(u)) {
      if (isMain && opts.html !== undefined && u === uploadUrl) {
        req.respond({ status: 200, contentType: 'text/html; charset=utf-8', body }).catch(() => {})
      } else {
        block()
      }
      return
    }
    if (!/^https?:/i.test(u)) { block(); return }
    assertPublicUrl(u, opts.lookup).then(
      () => req.continue().catch(() => {}),
      block,
    )
  })

  try {
    await page.goto(target, { waitUntil: 'load', timeout: VIEWPORT_TIMEOUT_MS })
  } catch (e) {
    if (mainBlocked) throw new Error('BLOCKED_URL')
    throw e
  }
  if (mainBlocked) throw new Error('BLOCKED_URL')
  return { page, width }
}

/**
 * 視窗模擬可能在導覽時遺失（見 browser.ts browserEndpoint）；用 media query 的寬度判斷（排版依據的 layout viewport）。
 * innerWidth 在手機內容過寬被縮放時會變大，不能用。
 */
export async function layoutWidthMatches(page: Page, width: number): Promise<{ matches: boolean; innerWidth: number }> {
  return page.evaluate((w: number) => ({
    matches: window.matchMedia(`(width: ${w}px)`).matches,
    innerWidth: window.innerWidth,
  }), width)
}

async function runViewport(context: BrowserContext, url: string, vp: ViewportKey, opts: CaptureViewportOpts): Promise<Omit<ViewportResult, 'viewport'>> {
  const startedAt = Date.now()
  const { page, width } = await openCapturePage(context, url, vp, opts)
  // networkidle 可能永遠等不到（long-poll、history 導覽），等一下就好，逾時照樣擷取
  await page.waitForNetworkIdle({ idleTime: NETWORK_IDLE_MS, timeout: NETWORK_IDLE_TIMEOUT_MS }).catch((e) => {
    if ((e as Error)?.name !== 'TimeoutError') throw e
  })
  // 寬度不對就不擷取，交給 withViewportRetry 換連線重試
  const layout = await layoutWidthMatches(page, width)
  if (!layout.matches) {
    console.error(`[figma-capture] ${vp} 視窗寬度不符（innerWidth ${layout.innerWidth}），預期 ${width}`)
    throw new Error('VIEWPORT_MISMATCH')
  }

  // 凍結前先記下動態資訊
  const motion = await page.evaluate(collectMotionInPage)
  const keyframes = await page.evaluate(collectKeyframesInPage)
  await page.evaluate(scrollThroughInPage, { intervalMs: SCROLL_INTERVAL_MS, maxMs: SCROLL_MAX_MS, maxPx: SCROLL_MAX_PX })
  await new Promise(r => setTimeout(r, SETTLE_MS))
  await page.evaluate(freezeAnimationsInPage)
  await page.evaluate(() => document.fonts.ready.then(() => undefined))

  const ex = await page.evaluate(extractInPage, { viewport: vp })
  walk(ex.root, (n) => {
    const m = motion[n.path]
    if (m) n.motion = m
  })

  // 整頁截圖最高 15000 CSS px（超長頁面只截上段）
  const shotHeight = Math.max(1, Math.min(Math.ceil(ex.pageHeight), MAX_SCREENSHOT_HEIGHT))
  const screenshot = Buffer.from(await page.screenshot({
    type: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: shotHeight },
  }))
  const elementShots: Record<string, Buffer> = {}
  const targetSet = new Set<string>()
  walk(ex.root, (n) => {
    if (n.image?.imageId.startsWith('screenshot:')) targetSet.add(n.image.imageId)
  })
  const targets = [...targetSet]
  const skippedShots = targets.slice(MAX_ELEMENT_SHOTS)
  for (const key of targets.slice(0, MAX_ELEMENT_SHOTS)) {
    const handle = await page.$(key.slice('screenshot:'.length)).catch(() => null)
    if (!handle) continue
    try {
      // canvas 直接讀自己的內容：不會拍到疊在上面的 header、文字，也不用重算整頁樣式（隱藏其他元素再截圖在長頁面要數十秒）。
      // 讀不到（跨網域圖片污染）才退回元素截圖。
      const dataUrl = await handle.evaluate(el => {
        if (!(el instanceof HTMLCanvasElement)) return null
        try { return el.toDataURL('image/png') } catch { return null }
      })
      elementShots[key] = dataUrl
        ? Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64')
        : Buffer.from(await handle.screenshot({ type: 'png' }))
    } catch {
      // 截不到（尺寸 0、已移除）就當缺圖
    } finally {
      await handle.dispose().catch(() => {})
    }
  }

  // hover 差異只量桌機；失敗不影響擷取。放在整頁截圖與元素截圖之後，hover 拖久也不會吃掉截圖時間。
  // runViewport 拿不到進度訊息，量測結果以 console.info 記錄
  if (vp === 'desktop') {
    try {
      // 整個 viewport 共用 VIEWPORT_TIMEOUT_MS：hover 最多用 20 秒，且不超過剩餘時間減 HOVER_TAIL_MS
      const remaining = VIEWPORT_TIMEOUT_MS - (Date.now() - startedAt) - HOVER_TAIL_MS
      const h = await measureHover(page, ex.root, { budgetMs: Math.max(0, Math.min(HOVER_BUDGET_MS, remaining)) })
      console.info(`[figma-capture] hover 量測 ${h.measured} 個${h.timedOut ? '（逾時，只量了部分）' : ''}`)
    } catch (e) {
      console.warn('[figma-capture] hover 量測失敗', (e as Error)?.message)
    }
  }

  const capture: ViewportCapture = {
    viewport: vp, width, pageHeight: ex.pageHeight, pageBackground: ex.pageBackground,
    fonts: ex.fonts, root: ex.root, keyframes, ok: true,
  }
  if (ex.gsapTweens) capture.gsapTweens = ex.gsapTweens
  return { capture, imageUrls: ex.imageUrls, screenshot, elementShots, skippedShots }
}

/** 視窗寬度不符時再試一次（attempt 每次都該開新連線）；其他結果原樣回傳。 */
export async function withViewportRetry<T extends { capture: { error?: string } }>(attempt: () => Promise<T>): Promise<T> {
  const first = await attempt()
  if (first.capture.error !== 'VIEWPORT_MISMATCH') return first
  return attempt()
}

/**
 * 開一個 browser context 執行 fn，結束一定關閉。
 * 開 context 超過 15 秒：之後才開好的 context 順手關掉，並釋放這筆擷取的連線；關閉超過 10 秒同樣釋放連線。
 */
export async function withCaptureContext<T>(browser: Browser, label: string, fn: (context: BrowserContext) => Promise<T>): Promise<T> {
  const opening = browser.createBrowserContext()
  let context: BrowserContext
  try {
    context = await withTimeout(opening, CONTEXT_OPEN_TIMEOUT_MS)
  } catch (e) {
    opening.then(c => c.close(), () => {}).catch(() => {})
    void releaseBrowser(browser)
    throw e
  }
  try {
    return await fn(context)
  } finally {
    await withTimeout(context.close(), CONTEXT_CLOSE_TIMEOUT_MS).catch((e) => {
      console.error(`[figma-capture] ${label} 關閉 context 失敗:`, (e as Error)?.message || e)
      void releaseBrowser(browser)
    })
  }
}

/** 擷取單一寬度；失敗不丟例外，回傳 capture.ok === false 與錯誤碼。 */
export async function captureViewport(browser: Browser, url: string, vp: ViewportKey, opts: CaptureViewportOpts = {}): Promise<Omit<ViewportResult, 'viewport'>> {
  try {
    return await withCaptureContext(browser, vp, (context) => {
      const work = runViewport(context, url, vp, opts)
      work.catch(() => {})   // 逾時後 context 被關，避免 unhandled rejection
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('TIMEOUT')), VIEWPORT_TIMEOUT_MS)
      })
      return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
    })
  } catch (e) {
    const code = errorCode(e, opts.html !== undefined)
    if (code !== 'BLOCKED_URL') console.error(`[figma-capture] ${vp} 擷取失敗:`, (e as Error)?.message || e)
    return failedViewport(vp, code, opts.width)
  }
}

function shotImageId(vp: ViewportKey, key: string): string {
  return createHash('sha1').update(`${key}@${vp}`).digest('hex').slice(0, 16)
}

const OVERFLOW_IMAGE_ID = createHash('sha1').update(OVERFLOW_IMAGE_KEY).digest('hex').slice(0, 16)

/**
 * 下載各寬度用到的圖片、存元素截圖，並把節點上的臨時 key 換成 imageId；
 * SVG 圖片內嵌成節點的 svg。會直接修改 results 內的節點樹。
 * 元素截圖先佔用總量額度，下載只能用剩下的；下載階段共用一個期限。
 */
export async function resolveImages(results: ViewportResult[], dir: string, dl: DownloadOpts = {}): Promise<{ images: Record<string, ImageAsset> }> {
  const ok = results.filter(r => r.capture.ok)
  const maxTotalBytes = dl.maxTotalBytes ?? MAX_TOTAL_IMAGE_BYTES
  const images: Record<string, ImageAsset> = {}
  const failed = (imageId: string, url: string, error: string): ImageAsset => ({ imageId, url, contentType: '', bytes: 0, ok: false, error })

  await mkdir(dir, { recursive: true })
  let shotBytes = 0
  for (const r of ok) {
    for (const key of r.skippedShots ?? []) {
      const id = shotImageId(r.viewport, key)
      images[id] = failed(id, key, 'TOO_MANY_IMAGES')
    }
    for (const [key, buf] of Object.entries(r.elementShots)) {
      const id = shotImageId(r.viewport, key)
      if (shotBytes + buf.length > maxTotalBytes) {
        images[id] = failed(id, key, 'TOTAL_LIMIT')
        continue
      }
      shotBytes += buf.length
      await writeFile(join(dir, id), buf)
      images[id] = { imageId: id, url: key, contentType: 'image/png', bytes: buf.length, ok: true }
    }
  }

  const urls: Record<string, string> = {}
  for (const r of ok) {
    for (const [k, u] of Object.entries(r.imageUrls)) urls[`${r.viewport}:${k}`] = u
  }
  const { keyToImageId, assets } = await downloadImages(urls, dir, {
    maxImages: MAX_IMAGES_PER_CAPTURE,
    deadlineMs: IMAGE_PHASE_DEADLINE_MS,
    ...dl,
    maxTotalBytes: maxTotalBytes - shotBytes,
  })
  Object.assign(images, assets)
  // data: URL 不存 base64（圖檔已寫入磁碟）
  for (const a of Object.values(images)) if (a.url.startsWith('data:')) a.url = 'data:…'

  for (const r of ok) {
    const mapKey = (key: string): string => {
      if (key === OVERFLOW_IMAGE_KEY) {
        images[OVERFLOW_IMAGE_ID] ??= failed(OVERFLOW_IMAGE_ID, '', 'TOO_MANY_IMAGES')
        return OVERFLOW_IMAGE_ID
      }
      if (!key.startsWith('screenshot:')) return keyToImageId[`${r.viewport}:${key}`] ?? key
      const id = shotImageId(r.viewport, key)
      images[id] ??= failed(id, key, 'SCREENSHOT_FAILED')
      return id
    }
    const nodes: RawNode[] = []
    walk(r.capture.root, n => nodes.push(n))
    for (const n of nodes) {
      if (n.backgroundImageIds) n.backgroundImageIds = n.backgroundImageIds.map(mapKey)
      if (!n.image) continue
      const id = mapKey(n.image.imageId)
      n.image.imageId = id
      const a = images[id]
      if (a?.ok && a.contentType === 'image/svg+xml' && a.bytes <= MAX_INLINE_SVG_BYTES) {
        n.svg = await readFile(join(dir, id), 'utf8')
        delete n.image
      }
    }
  }
  return { images }
}

function dedupeFonts(results: ViewportResult[]): FontUse[] {
  const seen = new Map<string, FontUse>()
  for (const r of results) {
    for (const f of r.capture.fonts) seen.set(`${f.family}|${f.weight}|${f.style}`, f)
  }
  return [...seen.values()]
}

async function setStep(id: string, step: string, message: string): Promise<void> {
  await FigmaCapture.updateOne({ _id: id }, { $set: { progress: { step, message } } })
}

/**
 * 寫出 capture.json、截圖並把紀錄標成 done。
 * 寫入前再確認紀錄還在：期間被刪掉（排隊中刪除、清理任務）就清掉已下載的檔案、不寫入，回傳 false。
 */
export async function finishCapture(id: string, url: string, results: ViewportResult[], images: Record<string, ImageAsset>): Promise<boolean> {
  if (!(await FigmaCapture.exists({ _id: id }))) {
    await removeCapture(id)
    return false
  }
  const okResults = results.filter(r => r.capture.ok)
  const viewports: Record<string, { ok: boolean; error?: string; nodeCount: number; pageHeight: number }> = {}
  for (const r of results) {
    viewports[r.viewport] = r.capture.ok
      ? { ok: true, nodeCount: countNodes(r.capture.root), pageHeight: r.capture.pageHeight }
      : { ok: false, error: errorText(r.capture.error), nodeCount: 0, pageHeight: 0 }
  }
  const doc: CaptureDoc = {
    schemaVersion: CAPTURE_SCHEMA_VERSION,
    url,
    capturedAt: new Date().toISOString(),
    viewports: Object.fromEntries(results.map(r => [r.viewport, r.capture])),
    images,
  }
  await writeCaptureDoc(id, doc)
  let totalBytes = 0
  for (const r of okResults) {
    await writeFile(screenshotPath(id, r.viewport), r.screenshot)
    totalBytes += r.screenshot.length
  }
  const assets = Object.values(images)
  for (const a of assets) if (a.ok) totalBytes += a.bytes

  await FigmaCapture.updateOne({ _id: id }, {
    $set: {
      status: 'done',
      progress: { step: 'done', message: '完成' },
      viewports,
      fonts: dedupeFonts(okResults),
      imageCount: assets.filter(a => a.ok).length,
      failedImageCount: assets.filter(a => !a.ok).length,
      totalBytes,
      finishedAt: new Date(),
    },
  })
  return true
}

const MOBILE_MIN_DESKTOP_WIDTH = 768

/**
 * 上傳檔要擷取哪些 viewport、用多寬（spec §5）：固定寬 → 照設計寬度（待判斷的依 768 分桌機 / 手機；
 * 手機檔寬 ≥ 768 也改用桌機設定，寬稿套手機模擬 DPR 2 不對）；會縮放的稿 → 該類別預設寬度，待判斷的兩個都擷取。
 */
export function planUploadViewports(kind: UploadKind, designWidth: number | null): { viewport: ViewportKey; width: number }[] {
  if (designWidth === null) {
    if (kind === 'auto') return [{ viewport: 'desktop', width: VIEWPORTS.desktop.width }, { viewport: 'mobile', width: VIEWPORTS.mobile.width }]
    return [{ viewport: kind, width: VIEWPORTS[kind].width }]
  }
  if (kind === 'desktop') return [{ viewport: 'desktop', width: designWidth }]
  return [{ viewport: designWidth >= MOBILE_MIN_DESKTOP_WIDTH ? 'desktop' : 'mobile', width: designWidth }]
}

/** 固定寬稿：最外層容器（第一個有尺寸的子節點）沒有 data-name 時用頁面名稱命名（spec §8）。 */
export function labelOuterContainer(root: RawNode, label: string): void {
  const outer = root.children.find(c => c.rect.width > 0 && c.rect.height > 0)
  if (outer && !outer.dataName && label) outer.dataName = label
}

interface UploadRecord { label?: string; uploadFiles?: { viewport: UploadKind; fileName: string }[] }

/** 上傳分支：每個來源檔判斷設計寬度、照計畫逐一擷取；讀不到來源檔 → 該檔的 viewport 失敗。 */
async function captureUploads(id: string, rec: UploadRecord): Promise<ViewportResult[]> {
  const results: ViewportResult[] = []
  for (const file of rec.uploadFiles ?? []) {
    const message = `上傳檔擷取中（${file.fileName}）`
    let html: string
    try {
      html = await readFile(sourcePath(id, file.viewport), 'utf8')
    } catch (e) {
      console.error(`[figma-capture] 讀取上傳檔失敗（${file.fileName}）:`, (e as Error)?.message || e)
      for (const { viewport, width } of planUploadViewports(file.viewport, null)) {
        results.push({ viewport, ...failedViewport(viewport, 'UPLOAD_OPEN_FAILED', width) })
      }
      continue
    }
    await setStep(id, file.viewport === 'mobile' ? 'mobile' : 'desktop', message)
    // meta 有寬度就不開瀏覽器；否則各量測自己連線（見 designWidth.ts）
    const designWidth = await detectDesignWidth(html)
    for (const { viewport: vp, width } of planUploadViewports(file.viewport, designWidth)) {
      await setStep(id, vp, message)
      const size = { width, height: VIEWPORTS[vp].height }
      const r = await withViewportRetry(() => withBrowser(browser => captureViewport(browser, '', vp, { html, width }), size))
      if (designWidth !== null && r.capture.ok) labelOuterContainer(r.capture.root, rec.label ?? '')
      results.push({ viewport: vp, ...r })
    }
  }
  return results
}

/** 佇列 runner：擷取兩個寬度（上傳：依來源檔規劃）、下載圖片、寫檔並更新紀錄。任何錯誤都寫成 failed，不會留在 running。 */
export async function runCapture(id: string): Promise<void> {
  try {
    const { connectDb } = await import('../../../../../server/utils/db')   // 延遲載入：db.ts 載入時會印連線資訊
    await connectDb()
    const rec = await FigmaCapture.findById(id).lean() as ({ url: string; source?: 'url' | 'upload' } & UploadRecord) | null
    if (!rec) return
    await FigmaCapture.updateOne({ _id: id }, {
      $set: { status: 'running', startedAt: new Date(), progress: { step: 'desktop', message: '桌機版擷取中' } },
      $unset: { error: 1 },
    })

    // 每個 viewport 各自連線，Chrome 真實視窗開成該寬度；擷取完就斷線（圖片下載不需要瀏覽器）
    let results: ViewportResult[] = []
    if (rec.source === 'upload') {
      results = await captureUploads(id, rec)
    } else {
      for (const vp of ['desktop', 'mobile'] as const) {
        await setStep(id, vp, vp === 'desktop' ? '桌機版擷取中' : '手機版擷取中')
        const { width, height } = VIEWPORTS[vp]
        const r = await withViewportRetry(() => withBrowser(browser => captureViewport(browser, rec.url, vp), { width, height }))
        results.push({ viewport: vp, ...r })
      }
    }

    if (!results.some(r => r.capture.ok)) {
      const viewports = Object.fromEntries(results.map(r => [r.viewport, { ok: false, error: errorText(r.capture.error), nodeCount: 0, pageHeight: 0 }]))
      await FigmaCapture.updateOne({ _id: id }, {
        $set: { status: 'failed', error: errorText(results[0]?.capture.error), viewports, finishedAt: new Date() },
      })
      return
    }

    await setStep(id, 'images', '下載圖片中')
    const { images } = await resolveImages(results, join(captureDir(id), 'images'))

    await setStep(id, 'saving', '儲存中')
    await finishCapture(id, rec.url, results, images)
  } catch (e: any) {
    console.error('[figma-capture] runCapture 失敗:', e?.message || e)
    try {
      await FigmaCapture.updateOne({ _id: id }, {
        $set: { status: 'failed', error: `擷取失敗：${e?.message || '未知錯誤'}`, finishedAt: new Date() },
      })
    } catch (e2: any) {
      console.error('[figma-capture] 無法寫入失敗狀態:', e2?.message || e2)
    }
  }
}

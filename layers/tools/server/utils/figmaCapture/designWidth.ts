/// <reference lib="dom" />
// 上傳 HTML 的設計寬度判斷（spec §5）：meta viewport 的 width，否則看 body 下第一個可見區塊是否固定寬。
import type { Browser } from 'puppeteer-core'
import type { ViewportKey } from '~~/layers/tools/shared/figma-capture/types'
import { type WindowSize, withBrowser, withTimeout } from './browser'
import { layoutWidthMatches, openCapturePage, viewportMetaContent, withCaptureContext } from './capture'
import type { HostLookup } from './ssrf'

// 量測各自連線的視窗尺寸（Chrome 真實視窗 = 量測寬度，見 browser.ts launchArgs）
const PROBE_SIZES: Record<ViewportKey, WindowSize> = {
  desktop: { width: 2560, height: 900 },
  mobile: { width: 390, height: 844 },
}
const DEADLINE_MS = 60_000   // 兩次量測（含重試、連線）合計
const TOLERANCE_PX = 1
const MIN_DESIGN_WIDTH = 320
const MAX_DESIGN_WIDTH = 2560

type Connect = <T>(fn: (b: Browser) => Promise<T>, size: WindowSize) => Promise<T>

/** 設計寬度只接受 320–2560；超出（含 meta 寫錯的 width=10000）視為會縮放的稿 → null。 */
export function clampDesignWidth(w: number | null): number | null {
  return w !== null && w >= MIN_DESIGN_WIDTH && w <= MAX_DESIGN_WIDTH ? w : null
}

/** `<meta name="viewport" content="…width=360…">` 的寬度；`device-width` 或沒有 → null。 */
export function metaViewportWidth(html: string): number | null {
  const content = viewportMetaContent(html)
  const w = content ? /(?:^|[,;\s])width\s*=\s*(\d+(?:\.\d+)?)\s*(?:$|[,;\s])/i.exec(content) : null
  return w ? Math.round(Number(w[1])) : null
}

/** 在頁面內執行：body 下第一個可見區塊元素（略過 none / contents / inline 與零尺寸）的 border-box 寬度。 */
function firstBlockWidthInPage(): number | null {
  for (const el of Array.from(document.body?.children ?? [])) {
    const display = getComputedStyle(el).display
    if (display === 'none' || display === 'contents' || display === 'inline') continue
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    return rect.width
  }
  return null
}

/** 一次量測：開 context、量第一個區塊；視窗寬度沒生效 → 'MISMATCH'（換新連線重試）。 */
async function probeOnce(browser: Browser, html: string, vp: ViewportKey, width: number, ms: number, lookup?: HostLookup): Promise<number | null | 'MISMATCH'> {
  return withCaptureContext(browser, `設計寬度 ${vp}`, context => withTimeout((async () => {
    const { page } = await openCapturePage(context, '', vp, { html, width, lookup })
    if (!(await layoutWidthMatches(page, width)).matches) return 'MISMATCH' as const
    return page.evaluate(firstBlockWidthInPage)
  })(), ms))
}

/** 以該量測尺寸各開一條連線（Chrome 真實視窗就是該寬度）；寬度沒生效就換新連線再試一次。 */
async function probe(connect: Connect, html: string, vp: ViewportKey, deadline: number, lookup?: HostLookup): Promise<number | null> {
  const size = PROBE_SIZES[vp]
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await connect(b => probeOnce(b, html, vp, size.width, Math.max(0, deadline - Date.now()), lookup), size)
    if (r !== 'MISMATCH') return r
    console.error(`[figma-capture] 設計寬度 ${vp} 視窗寬度不符（預期 ${size.width}）${attempt ? '，放棄' : '，重試'}`)
  }
  return null
}

async function probeDesignWidth(connect: Connect, html: string, deadline: number, lookup?: HostLookup): Promise<number | null> {
  const wide = await probe(connect, html, 'desktop', deadline, lookup)
  if (wide === null || wide >= PROBE_SIZES.desktop.width) return null
  const narrow = await probe(connect, html, 'mobile', deadline, lookup)
  if (narrow === null || Math.abs(narrow - wide) > TOLERANCE_PX) return null
  return clampDesignWidth(Math.round(wide))
}

/**
 * 上傳 HTML 的設計寬度：meta viewport 的 width（有就不開瀏覽器）；否則以 2560（桌機設定）與 390（手機設定）各開一次，
 * body 第一個可見區塊的 border-box 寬度兩次相同（±1px）且小於 2560 → 該寬度。會隨視窗縮放、量測失敗、
 * 超出 320–2560、或兩次量測合計超過 60 秒 → null。
 */
export async function detectDesignWidth(html: string, opts: { lookup?: HostLookup; connect?: Connect } = {}): Promise<number | null> {
  const meta = metaViewportWidth(html)
  if (meta !== null) return clampDesignWidth(meta)
  const deadline = Date.now() + DEADLINE_MS
  try {
    return await withTimeout(probeDesignWidth(opts.connect ?? withBrowser, html, deadline, opts.lookup), DEADLINE_MS)
  } catch (e) {
    console.error('[figma-capture] 設計寬度判斷失敗:', (e as Error)?.message || e)
    return null
  }
}

// SVG 安全檢查：擋掉能執行 script 的 SVG（I4，Les 決定「擋含 script 的 SVG」，其他 SVG 照常）。
// SVG 上傳到客戶站媒體庫後，有人直接開那個網址時，裡面的 script 會在媒體網域執行（stored XSS）。
// 這裡寧可誤擋（例如註解裡寫了 <script>），也不放過；被擋時錯誤訊息用中文說明原因，請 PM 換檔或轉成 PNG。

/** 解開 XML 字元參照（&#106; &#x6A; 含前導零、漏分號）與幾個常被拿來藏字的 HTML 具名實體。 */
function decodeRefs(s: string): string {
  return s
    .replace(/&#x0*([0-9a-f]{1,6});?/gi, (_, h: string) => safeChar(Number.parseInt(h, 16)))
    .replace(/&#0*([0-9]{1,7});?/g, (_, d: string) => safeChar(Number.parseInt(d, 10)))
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
}

const safeChar = (n: number) => (Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '')

/**
 * 檢查 SVG 內容，有危險就回傳中文原因，安全回 null。呼叫端只對 image/svg+xml 呼叫（二進位檔可能剛好含有這些字串）。擋的東西：
 * - `<script>`（含 `svg:script`、`html:script` 等命名空間前綴）
 * - `<foreignObject>`（可以塞任意 HTML）
 * - 任何 `on*=` 事件屬性（含前綴、屬性前換行），以及用 `<set>`／`<animate>` 的 `attributeName="on…"` 設事件
 * - `javascript:` 網址（解開字元參照、拿掉空白與控制字元後再比對，涵蓋 href、xlink:href、animate 的 values 等）
 * - DTD 自訂實體 `<!ENTITY`（可以把上面的字串藏在實體裡）
 */
export function findUnsafeSvg(data: Buffer): string | null {
  const raw = data.toString('utf8').replace(/^﻿/, '')
  if (/<!ENTITY/i.test(raw)) return 'SVG 裡有 DTD 自訂實體（<!ENTITY>），可能用來隱藏 script，為了安全不接受'
  if (/<\s*(?:[\w.-]+:)?script\b/i.test(raw)) return 'SVG 裡有 <script>，打開檔案時會執行程式，為了安全不接受'
  if (/<\s*(?:[\w.-]+:)?foreignObject\b/i.test(raw)) return 'SVG 裡有 <foreignObject>（可以嵌入任意網頁內容），為了安全不接受'
  if (/(?:^|[\s"'/])(?:[\w.-]+:)?on[\w.:-]*\s*=/i.test(raw) || /attributeName\s*=\s*["']\s*(?:[\w.-]+:)?on/i.test(decodeRefs(raw))) {
    return 'SVG 裡有 on 開頭的事件屬性（例如 onload、onclick），打開檔案時會執行程式，為了安全不接受'
  }
  // 瀏覽器解析網址時會忽略空白與控制字元，所以 java\nscript: 也算
  const squashed = decodeRefs(raw).replace(/[\u0000- \u007f-\u009f]+/g, '')
  if (/javascript:/i.test(squashed)) return 'SVG 裡有 javascript: 網址，點下去會執行程式，為了安全不接受'
  return null
}

/**
 * Figma 外掛 API 的 CORS（網頁轉 Figma）。
 *
 * 外掛 UI 跑在 Figma 的 iframe 裡，origin 是 `null`，所以只能用 `*`。這是安全的：
 * 外掛 API 只認 `Authorization: Bearer`，不讀 cookie，也不送 `Access-Control-Allow-Credentials`，
 * 別的網站就算能發請求也拿不到使用者的 session。只作用在 `/api/figma-plugin/`，其他 API 不受影響。
 *
 * 檔名排序在 logger.ts 前面，所以 preflight 在記錄 / 限流之前就回 204。
 */
const PREFIX = '/api/figma-plugin/'

export default defineEventHandler((event) => {
  if (!event.node.req.url?.startsWith(PREFIX)) return

  setResponseHeaders(event, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  })

  if (event.method === 'OPTIONS') {
    setResponseHeader(event, 'Access-Control-Max-Age', 600)
    setResponseStatus(event, 204)
    return ''
  }
})

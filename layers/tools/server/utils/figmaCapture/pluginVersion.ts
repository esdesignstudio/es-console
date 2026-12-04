// Figma 外掛版本資訊（GET /api/figma-plugin/version）。外掛發新版時改這裡。
// 3.0.0：改連 ES Console（console.e-s.tw）。2.x 連的是 studio-core，在這裡用不到，最低版本直接拉到 3.0.0。
export const PLUGIN_LATEST_VERSION = '3.0.0'
export const PLUGIN_MIN_SUPPORTED_VERSION = '3.0.0'
export const PLUGIN_DOWNLOAD_URL = '/downloads/es-html-to-figma.zip'

/** 版本號比較（a < b → -1）；邏輯同外掛 pure.ts，但 server 不 import 外掛程式碼。亂寫的片段當 0。 */
export function compareVersions(a: string, b: string): -1 | 0 | 1 {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0)
  const pb = b.split('.').map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}

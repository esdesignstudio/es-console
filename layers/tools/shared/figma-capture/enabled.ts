/**
 * 「網頁轉 Figma」總開關（runtimeConfig.figmaCaptureEnabled / public.figmaCaptureEnabled）。
 * 環境變數經 Nuxt 解析後可能是 boolean、數字或字串；只有 true / 1 / '1' / 'true' 算開啟，其餘（含未設定）都關閉。
 */
export function isEnabledFlag(v: unknown): boolean {
  if (v === true || v === 1) return true
  if (typeof v !== 'string') return false
  const s = v.trim().toLowerCase()
  return s === '1' || s === 'true'
}

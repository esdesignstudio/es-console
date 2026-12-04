/**
 * 側邊主選單收合狀態（桌機版）
 *
 * - 收合時整條 sidebar 寬度變 3.5rem，只剩 icon，hover 用原生 tooltip 顯示標題
 * - 藉由 CSS 變數 `--sc-sidebar-w` 讓 layout / topbar brand 一併收合
 * - 狀態存 localStorage，跨頁 / 重新整理後保持
 * - 只在 client 有意義（SSR 時 return 預設值即可）
 */
const STORAGE_KEY = 'es-console:sidebar-collapsed'
const _collapsed = ref(false)
let _initialized = false

function apply(collapsed: boolean) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (collapsed) {
    root.dataset.sidebar = 'collapsed'
  } else {
    delete root.dataset.sidebar
  }
}

export function useSidebarCollapsed() {
  if (!_initialized && import.meta.client) {
    _initialized = true
    try {
      _collapsed.value = localStorage.getItem(STORAGE_KEY) === '1'
      apply(_collapsed.value)
    } catch {}
  }
  function toggle() {
    _collapsed.value = !_collapsed.value
    apply(_collapsed.value)
    try { localStorage.setItem(STORAGE_KEY, _collapsed.value ? '1' : '0') } catch {}
  }
  return { collapsed: _collapsed, toggle }
}

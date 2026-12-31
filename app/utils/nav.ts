export interface ConsoleModule {
  id: string
  label: string
  icon: string
  order: number
  /** flag：有設時，只有 useState('consoleNavFlags') 裡這個旗標為 true 才顯示（例如只給管理員的頁面；旗標由 layer 自己設定）。 */
  items: { label: string; to: string; icon?: string; flag?: string }[]
}

/** 側欄群組：依 order 排序，並拿掉旗標沒打開的項目（只是隱藏入口，權限仍由 API 檢查）。 */
export function visibleNavGroups(modules: ConsoleModule[], flags: Record<string, boolean>): ConsoleModule[] {
  return navGroups(modules).map(m => ({ ...m, items: m.items.filter(i => !i.flag || flags[i.flag] === true) }))
}

/** 目前頁面對應的側欄項目：路徑相同或在它底下，有好幾個符合時取最長的（/monitor/sites 不會連 /monitor 一起亮）。 */
export function activeNavPath(modules: ConsoleModule[], path: string): string | undefined {
  return modules.flatMap(m => m.items.map(i => i.to))
    .filter(to => path === to || path.startsWith(`${to}/`))
    .sort((a, b) => b.length - a.length)[0]
}

/** 側欄群組：依 order 由小到大排序，核心的「系統」群組固定最後（不論 order）。不改動傳入陣列。 */
export function navGroups(modules: ConsoleModule[]): ConsoleModule[] {
  const rank = (m: ConsoleModule) => (m.id === 'system' ? Number.POSITIVE_INFINITY : m.order)
  return [...modules].sort((a, b) => {
    const ra = rank(a)
    const rb = rank(b)
    return ra === rb ? 0 : ra < rb ? -1 : 1
  })
}

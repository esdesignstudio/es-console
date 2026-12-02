export interface ConsoleModule {
  id: string
  label: string
  icon: string
  order: number
  items: { label: string; to: string; icon?: string }[]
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

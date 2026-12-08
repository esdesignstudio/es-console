import { describe, expect, it } from 'vitest'
import { navGroups, visibleNavGroups } from '../app/utils/nav'

describe('navGroups', () => {
  it('依 order 排序，系統固定最後', () => {
    const out = navGroups([
      { id: 'system', label: '系統', icon: 'x', order: 1000, items: [] },
      { id: 'b', label: 'B', icon: 'x', order: 20, items: [] },
      { id: 'ai', label: 'AI 服務', icon: 'x', order: 10, items: [] },
    ])
    expect(out.map(m => m.id)).toEqual(['ai', 'b', 'system'])
  })
})

describe('visibleNavGroups', () => {
  it('有 flag 的項目只在旗標為 true 時顯示；沒 flag 的照常', () => {
    const mods = [{ id: 'dcsn', label: '臘腸狗', icon: 'x', order: 30, items: [
      { label: '站台', to: '/dcsn/sites' },
      { label: '所有連線', to: '/dcsn/all-connections', flag: 'dcsnAdmin' },
    ] }]
    expect(visibleNavGroups(mods, {})[0]!.items.map(i => i.label)).toEqual(['站台'])
    expect(visibleNavGroups(mods, { dcsnAdmin: false })[0]!.items.map(i => i.label)).toEqual(['站台'])
    expect(visibleNavGroups(mods, { dcsnAdmin: true })[0]!.items.map(i => i.label)).toEqual(['站台', '所有連線'])
    expect(mods[0]!.items).toHaveLength(2)
  })
})

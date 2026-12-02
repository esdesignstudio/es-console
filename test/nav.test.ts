import { describe, expect, it } from 'vitest'
import { navGroups } from '../app/utils/nav'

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

import { describe, expect, it } from 'vitest'
import { kindGroup, kindLabel, sumByGroup } from '../layers/ai/app/utils/aiKinds'

describe('aiKinds', () => {
  it('認得的代號顯示群組與步驟', () => {
    expect(kindLabel('fill')).toBe('AI 上稿・填入欄位')
    expect(kindLabel('find_guide')).toBe('找東西・回答操作問題')
    expect(kindGroup('translate')).toBe('編輯助手')
    expect(kindLabel('find_edit')).toBe('找東西・改欄位')
    expect(kindLabel('upload_scope')).toBe('AI 上稿・判斷範圍')
  })

  it('新代號直接顯示代號、群組為其他', () => {
    expect(kindLabel('brand_new')).toBe('brand_new')
    expect(kindGroup('brand_new')).toBe('其他')
  })

  it('依群組加總、費用高到低', () => {
    const got = sumByGroup([
      { kind: 'find_interpret', calls: 12, cost_usd: 0.09 },
      { kind: 'fill', calls: 50, cost_usd: 11.8 },
      { kind: 'find_guide', calls: 5, cost_usd: 0.14 },
      { kind: 'map', calls: 9, cost_usd: 5.1 },
    ])
    expect(got.map(g => g.group)).toEqual(['AI 上稿', '找東西'])
    expect(got[0]).toEqual({ group: 'AI 上稿', calls: 59, cost_usd: 16.9 })
    expect(got[1]!.calls).toBe(17)
    expect(got[1]!.cost_usd).toBeCloseTo(0.23)
  })

  it('沒有 kinds（舊版 es-ai）回空陣列', () => {
    expect(sumByGroup(undefined)).toEqual([])
  })
})

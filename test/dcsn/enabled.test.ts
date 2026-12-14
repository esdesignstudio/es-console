import { describe, expect, it } from 'vitest'
import { DEFAULT_OPEN_HOURS, OPEN_HOURS, canWrite, isMcpEnabled, isSiteOpen } from '../../layers/dcsn/server/utils/enabled'

describe('isMcpEnabled', () => {
  it('只有 true / 1 / "true" / "1" 算開啟', () => {
    expect(isMcpEnabled({ dcsnMcpEnabled: 'true' })).toBe(true)
    expect(isMcpEnabled({ dcsnMcpEnabled: '1' })).toBe(true)
    expect(isMcpEnabled({ dcsnMcpEnabled: 'false' })).toBe(false)
    expect(isMcpEnabled({})).toBe(false)
  })
})

describe('isSiteOpen', () => {
  it('期限內為開、過期或沒設為關', () => {
    expect(isSiteOpen({ enabledUntil: new Date(Date.now() + 1000) })).toBe(true)
    expect(isSiteOpen({ enabledUntil: new Date(Date.now() - 1) })).toBe(false)
    expect(isSiteOpen({ enabledUntil: null })).toBe(false)
  })
  it('可指定現在時間', () => {
    const until = new Date('2026-12-08T10:00:00Z')
    expect(isSiteOpen({ enabledUntil: until }, new Date('2026-12-08T09:59:59Z'))).toBe(true)
    expect(isSiteOpen({ enabledUntil: until }, until)).toBe(false)
  })
})

describe('開放時數', () => {
  it('可選 1、4、8 小時、1 天、7 天，預設 7 天（2026-12-14 Les 決定：打開一次撐一週）', () => {
    expect([...OPEN_HOURS]).toEqual([1, 4, 8, 24, 168])
    expect(DEFAULT_OPEN_HOURS).toBe(168)
  })
})

describe('canWrite（2026-12-14 Les 決定：測試站常開；正式站要打開才能寫入）', () => {
  it('測試站不管有沒有打開都可以寫入；正式站要在打開期間', () => {
    expect(canWrite({ env: 'test', enabledUntil: null })).toBe(true)
    expect(canWrite({ env: 'prod', enabledUntil: null })).toBe(false)
    expect(canWrite({ env: 'prod', enabledUntil: new Date(Date.now() + 1000) })).toBe(true)
    expect(canWrite({ env: 'prod', enabledUntil: new Date(Date.now() - 1) })).toBe(false)
  })
})

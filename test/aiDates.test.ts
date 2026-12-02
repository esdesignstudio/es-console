import { describe, expect, it } from 'vitest'
import {
  addDays,
  defaultUsageRange,
  formatUsd,
  periodFromApi,
  periodLastDay,
  periodToApi,
  taipeiMidnight,
  toTaipeiDate,
  usageColor,
  usagePercent,
  usageQuery,
} from '../layers/ai/app/utils/aiDates'

describe('日期換算', () => {
  it('toTaipeiDate 用台北日曆日', () => {
    expect(toTaipeiDate('2026-11-30T16:00:00Z')).toBe('2026-12-01')
    expect(toTaipeiDate('2026-11-30T15:59:59Z')).toBe('2026-11-30')
    expect(toTaipeiDate(null)).toBe('')
    expect(toTaipeiDate('nope')).toBe('')
  })

  it('addDays 跨月、跨年、閏年', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28')
    expect(addDays('bad', 1)).toBe('')
  })

  it('periodToApi：起日 00:00、期末隔天 00:00（+08:00）', () => {
    expect(periodToApi('2026-12-01', '2027-11-30')).toEqual({
      period_start: '2026-12-01T00:00:00+08:00',
      period_end: '2027-12-01T00:00:00+08:00',
    })
    expect(() => periodToApi('', '2027-11-30')).toThrow()
  })

  it('periodFromApi：服務的不含結束時刻 → 畫面最後一天', () => {
    // 服務以 UTC 回傳：台北 2026-12-01 00:00 = 2026-11-30T16:00:00Z
    expect(periodFromApi('2026-11-30T16:00:00Z', '2027-11-30T16:00:00Z')).toEqual({ start: '2026-12-01', end: '2027-11-30' })
    expect(periodFromApi(null, null)).toEqual({ start: '', end: '' })
    expect(periodLastDay('2027-01-01T00:00:00+08:00')).toBe('2026-12-31')
  })

  it('periodToApi 與 periodFromApi 互為反函數', () => {
    const api = periodToApi('2027-02-01', '2027-02-28')
    const utc = (s: string) => new Date(s).toISOString().replace('.000Z', 'Z')
    expect(periodFromApi(utc(api.period_start), utc(api.period_end))).toEqual({ start: '2027-02-01', end: '2027-02-28' })
  })

  it('usageQuery：to 改成隔天（服務端不含）', () => {
    expect(usageQuery({ start: '2026-01-01', end: '2026-12-31' })).toEqual({ from: '2026-01-01', to: '2027-01-01' })
    expect(usageQuery({ start: '', end: '' })).toEqual({})
  })

  it('defaultUsageRange：有期間用期間，否則含本月的近 12 個月', () => {
    expect(defaultUsageRange({ period_start: '2026-11-30T16:00:00Z', period_end: '2027-11-30T16:00:00Z' })).toEqual({ start: '2026-12-01', end: '2027-11-30' })
    // 台北 2026-12-01 01:00
    expect(defaultUsageRange(null, new Date('2026-11-30T17:00:00Z'))).toEqual({ start: '2026-01-01', end: '2026-12-31' })
    expect(defaultUsageRange({ period_start: null, period_end: null }, new Date('2026-11-26T04:00:00Z'))).toEqual({ start: '2025-12-01', end: '2026-11-30' })
  })
})

describe('用量', () => {
  it('usagePercent', () => {
    expect(usagePercent(5, 0)).toBeNull()
    expect(usagePercent(40, 50)).toBe(80)
  })

  it('80% 以下綠、80% 以上橘、超過 100% 紅', () => {
    expect(usageColor(usagePercent(40, 50))).toBe('success')
    expect(usageColor(usagePercent(41, 50))).toBe('warning')
    expect(usageColor(usagePercent(50, 50))).toBe('warning')
    expect(usageColor(usagePercent(51, 50))).toBe('error')
    expect(usageColor(null)).toBe('warning')
  })

  it('formatUsd', () => {
    expect(formatUsd(23)).toBe('$23.00')
    expect(formatUsd(undefined)).toBe('$0.00')
  })

  it('taipeiMidnight', () => {
    expect(taipeiMidnight('2026-12-01')).toBe('2026-12-01T00:00:00+08:00')
  })
})

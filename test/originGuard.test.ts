import { describe, expect, it } from 'vitest'
import { isOriginAllowed, parseOrigin } from '../server/utils/originGuard'

const base = { method: 'POST', path: '/api/ai/sites/sit/token', origin: undefined as string | undefined, secFetchSite: undefined as string | undefined, expectedOrigin: 'https://console.e-s.tw' }
const ok = (o: Partial<typeof base>) => isOriginAllowed({ ...base, ...o })

describe('isOriginAllowed：寫入', () => {
  it('Origin 相符放行', () => expect(ok({ origin: 'https://console.e-s.tw' })).toBe(true))
  it('其他子網域擋下', () => expect(ok({ origin: 'https://evil.e-s.tw' })).toBe(false))
  it('Origin: null 擋下', () => expect(ok({ origin: 'null' })).toBe(false))
  it('沒有 Origin：same-site／cross-site 擋下，same-origin 放行', () => {
    expect(ok({ secFetchSite: 'same-site' })).toBe(false)
    expect(ok({ secFetchSite: 'cross-site' })).toBe(false)
    expect(ok({})).toBe(false)
    expect(ok({ secFetchSite: 'same-origin' })).toBe(true)
  })
  it('PATCH／PUT／DELETE 同樣檢查', () => {
    for (const method of ['PATCH', 'PUT', 'DELETE']) expect(ok({ method, origin: 'https://x.e-s.tw' })).toBe(false)
  })
  it('非 /api 路徑不檢查', () => expect(ok({ path: '/auth/logout', origin: 'https://x.e-s.tw' })).toBe(true))
})

describe('isOriginAllowed：GET', () => {
  it('一般 GET 不檢查', () => expect(ok({ method: 'GET', path: '/api/ai/sites', secFetchSite: 'cross-site' })).toBe(true))
  it('usage.csv 只收 same-origin／none', () => {
    const g = { method: 'GET', path: '/api/ai/usage.csv?from=2026-12' }
    expect(ok({ ...g, secFetchSite: 'same-origin' })).toBe(true)
    expect(ok({ ...g, secFetchSite: 'none' })).toBe(true)
    expect(ok({ ...g, secFetchSite: 'same-site' })).toBe(false)
    expect(ok({ ...g, secFetchSite: 'cross-site' })).toBe(false)
  })
  it('usage.csv 沒有 Sec-Fetch-Site：Origin 必須相符或不存在', () => {
    const g = { method: 'GET', path: '/api/ai/usage.csv' }
    expect(ok({ ...g, origin: 'https://console.e-s.tw' })).toBe(true)
    expect(ok({ ...g, origin: 'https://evil.e-s.tw' })).toBe(false)
    expect(ok({ ...g })).toBe(true)
  })
})

it('parseOrigin', () => {
  expect(parseOrigin('https://console.e-s.tw/')).toBe('https://console.e-s.tw')
  expect(parseOrigin('')).toBeNull()
  expect(parseOrigin('ftp://x')).toBeNull()
})

it('Figma 外掛 API（Origin: null）不驗來源；其他寫入 API 照驗', () => {
  expect(isOriginAllowed({ method: 'POST', path: '/api/figma-plugin/exchange', origin: 'null', secFetchSite: 'cross-site', expectedOrigin: 'https://console.e-s.tw' })).toBe(true)
  expect(isOriginAllowed({ method: 'POST', path: '/api/tools/figma-plugin/link-code', origin: 'null', secFetchSite: 'cross-site', expectedOrigin: 'https://console.e-s.tw' })).toBe(false)
})

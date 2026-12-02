import { describe, expect, it } from 'vitest'
import { safeRedirect } from '../server/utils/safeRedirect'

describe('safeRedirect', () => {
  it('站內路徑（含 query、hash）原樣回傳', () => {
    expect(safeRedirect('/ai/sites')).toBe('/ai/sites')
    expect(safeRedirect('/ai/sites?a=1#x')).toBe('/ai/sites?a=1#x')
  })
  it('預設與不合格都回 /', () => {
    for (const bad of [undefined, null, '', 42, ['/a'], 'ai/sites', 'https://evil.test', '//evil.test', '/\\evil.test',
      '/a b', '/a\nb', '/%2f%2fevil.test', '/%5Cevil.test', '/%zz', 'javascript:alert(1)'])
      expect(safeRedirect(bad), String(bad)).toBe('/')
  })
  it('可指定 fallback', () => {
    expect(safeRedirect('//x', '/home')).toBe('/home')
  })
  it('不導回登入相關頁面', () => {
    expect(safeRedirect('/login-error?code=denied')).toBe('/')
    expect(safeRedirect('/auth/sso/callback?code=1')).toBe('/')
  })
})

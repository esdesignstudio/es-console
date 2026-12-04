import { describe, expect, it } from 'vitest'
import { parseFontFamilyList, resolveFont } from '~~/layers/tools/shared/figma-capture/fonts'

const avail = [
  { family: 'Inter', style: 'Regular' },
  { family: 'Inter', style: 'Bold' },
  { family: 'Inter', style: 'Italic' },
  { family: 'Noto Sans TC', style: 'Regular' },
  { family: 'Noto Sans TC', style: 'Medium' },
  { family: 'Noto Serif TC', style: 'Regular' },
  { family: 'Archivo', style: 'Medium' },
]

describe('resolveFont', () => {
  it('picks the first available family and closest weight', () => {
    expect(resolveFont(['Archivo', 'Helvetica Neue'], 500, false, avail, 'Hello'))
      .toEqual({ family: 'Archivo', style: 'Medium', substitutedFrom: null })
  })
  it('finds a later family in the list without substitution', () => {
    expect(resolveFont(['PS-Aelyn-Regular', 'Noto Serif TC'], 400, false, avail, '你好'))
      .toEqual({ family: 'Noto Serif TC', style: 'Regular', substitutedFrom: null })
  })
  it('substitutes serif CJK with Noto Serif TC', () => {
    expect(resolveFont(['PS-Aelyn-Regular', 'serif'], 400, false, avail, '你好'))
      .toEqual({ family: 'Noto Serif TC', style: 'Regular', substitutedFrom: 'PS-Aelyn-Regular' })
  })
  it('substitutes CJK with Noto Sans TC at closest weight', () => {
    expect(resolveFont(['Foo'], 600, false, avail, '中文'))
      .toEqual({ family: 'Noto Sans TC', style: 'Medium', substitutedFrom: 'Foo' })
  })
  it('prefers closest weight over italic when no italic at that weight', () => {
    expect(resolveFont(['Foo'], 700, true, avail, 'abc'))
      .toEqual({ family: 'Inter', style: 'Bold', substitutedFrom: 'Foo' })
  })
  it('uses italic when available at the chosen weight', () => {
    expect(resolveFont(['Inter'], 400, true, avail, 'abc'))
      .toEqual({ family: 'Inter', style: 'Italic', substitutedFrom: null })
  })
  it('does not treat sans-serif as serif', () => {
    expect(resolveFont(['Foo', 'sans-serif'], 400, false, avail, '你好').family).toBe('Noto Sans TC')
  })
  it('detects Ming / 明 names as serif', () => {
    expect(resolveFont(['PMingLiU'], 400, false, avail, '你好').family).toBe('Noto Serif TC')
    expect(resolveFont(['新細明體'], 400, false, avail, '你好').family).toBe('Noto Serif TC')
  })
})

describe('parseFontFamilyList', () => {
  it('strips quotes and keeps generics', () => {
    expect(parseFontFamilyList('"Noto Sans JP", Hiragino Sans, sans-serif'))
      .toEqual(['Noto Sans JP', 'Hiragino Sans', 'sans-serif'])
    expect(parseFontFamilyList("'A B',  serif")).toEqual(['A B', 'serif'])
  })
})

import { describe, it, expect } from 'vitest'
import { layerName } from '~~/layers/tools/server/utils/figmaCapture/naming'
import { raw } from './helpers'

describe('layerName', () => {
  it('語意 tag + 有意義 class', () => {
    expect(layerName(raw({ tag: 'section', classList: ['py-10', 'hero', 'data-v-1a2b3c'] }))).toBe('section.hero')
  })
  it('全是無意義 class 回 div', () => {
    expect(layerName(raw({ tag: 'div', classList: ['flex', 'md:grid', 'card_x8Kd2'] }))).toBe('div')
  })
  it('div 用有意義 class', () => {
    expect(layerName(raw({ tag: 'div', classList: ['news-card'] }))).toBe('news-card')
  })
  it('swiper 狀態 class 無意義', () => {
    expect(layerName(raw({ classList: ['swiper-slide-active'] }))).toBe('div')
  })
  it('#id', () => {
    expect(layerName(raw({ elId: 'faq' }))).toBe('#faq')
  })
  it('文字前 20 字', () => {
    expect(layerName(raw({ text: { characters: '關於我們的故事與理念介紹，超過二十字的部分', runs: [] } }))).toBe('關於我們的故事與理念介紹，超過二十字的部')
  })
  it('語意 tag 無 class 回 tag', () => {
    expect(layerName(raw({ tag: 'nav' }))).toBe('nav')
  })
  it('data-name 優先', () => {
    expect(layerName(raw({ tag: 'section', classList: ['hero'], dataName: '主視覺' }))).toBe('主視覺')
  })
  it('空白 data-name 退回原規則', () => {
    expect(layerName(raw({ tag: 'section', classList: ['hero'], dataName: '   ' }))).toBe('section.hero')
  })
  it('data-name 截 40 字', () => {
    expect(layerName(raw({ dataName: 'あ'.repeat(50) }))).toBe('あ'.repeat(40))
  })
})

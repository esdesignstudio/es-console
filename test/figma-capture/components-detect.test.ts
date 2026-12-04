import { beforeEach, describe, expect, it } from 'vitest'
import type { RawNode } from '~~/layers/tools/shared/figma-capture/types'
import { detectCandidates } from '~~/layers/tools/server/utils/figmaCapture/components/detect'
import { layoutSignature, pairingSignature } from '~~/layers/tools/server/utils/figmaCapture/components/signature'
import { raw, resetRawId } from './helpers'

beforeEach(() => resetRawId())

const txt = (characters: string, extra: Partial<RawNode> = {}): RawNode =>
  raw({ tag: 'p', rect: { x: 0, y: 0, width: 100, height: 20 }, text: { characters, runs: [] }, ...extra })

const card = (title: string, width = 300, cls = ['card']): RawNode => raw({
  classList: cls,
  rect: { x: 0, y: 0, width, height: 200 },
  style: { 'background-color': 'rgb(255, 255, 255)' },
  children: [
    raw({ tag: 'img', image: { imageId: 'i', objectFit: 'cover' }, rect: { x: 0, y: 0, width, height: 100 } }),
    txt(title, { tag: 'h3' }),
  ],
})

const page = (...children: RawNode[]): RawNode =>
  raw({ tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 2000 }, children })

describe('detectCandidates', () => {
  it('三張只有文字不同的卡片成一群，名稱取 class', () => {
    const g = detectCandidates(page(card('A'), card('B'), card('C')))
    expect(g).toHaveLength(1)
    expect(g[0]!.nodes).toHaveLength(3)
    expect(g[0]!.name).toBe('card')
    expect(g[0]!.interactiveOnly).toBe(false)
  })

  it('卡片裡重複的 li 不會另外成群（祖先已在群裡）', () => {
    const withList = (t: string) => raw({
      classList: ['card'], rect: { x: 0, y: 0, width: 300, height: 300 },
      style: { 'background-color': 'rgb(255,255,255)' },
      children: [raw({ tag: 'ul', children: [1, 2, 3].map(i => raw({
        tag: 'li', rect: { x: 0, y: 0, width: 200, height: 20 },
        style: { 'box-shadow': 'rgba(0,0,0,.2) 0 1px 2px 0' }, children: [txt(`${t}${i}`)],
      })) })],
    })
    const g = detectCandidates(page(withList('a'), withList('b')))
    expect(g).toHaveLength(1)
    expect(g[0]!.name).toBe('card')
  })

  it('只出現一次的不成群；只有一個 <a> 文字連結的不成群（太小）', () => {
    expect(detectCandidates(page(card('A')))).toEqual([])
    const link = () => raw({ tag: 'a', rect: { x: 0, y: 0, width: 80, height: 20 }, text: { characters: 'more', runs: [] } })
    expect(detectCandidates(page(link(), link(), link()))).toEqual([])
  })

  it('寬度差 > 30% 的不同群', () => {
    const g = detectCandidates(page(card('A', 300), card('B', 500), card('C', 310)))
    expect(g).toHaveLength(1)
    expect(g[0]!.nodes.map(n => n.rect.width)).toEqual([300, 310])
  })

  it('有 hover 的單一按鈕成群（interactiveOnly），而且可以在卡片群裡面', () => {
    const withBtn = (t: string) => {
      const c = card(t)
      c.children.push(raw({
        tag: 'button', path: `btn-${t}`, rect: { x: 0, y: 0, width: 80, height: 30 },
        text: { characters: 'Go', runs: [] }, hover: { [`btn-${t}`]: { 'background-color': 'red' } },
      }))
      return c
    }
    const g = detectCandidates(page(withBtn('A'), withBtn('B')))
    const cards = g.find(x => !x.interactiveOnly)!
    expect(cards.nodes).toHaveLength(2)
    const btn = g.find(x => x.interactiveOnly)!
    expect(btn.nodes).toHaveLength(2)
    expect(btn.name).toBe('Button')

    const single = detectCandidates(page(raw({
      tag: 'button', rect: { x: 0, y: 0, width: 80, height: 30 },
      text: { characters: 'Go', runs: [] }, hover: { x: { color: 'red' } },
    })))
    expect(single).toHaveLength(1)
    expect(single[0]!.interactiveOnly).toBe(true)
  })

  it('超過 maxGroups 時依出現次數 × 面積取前面的', () => {
    const big = (n: number) => Array.from({ length: n }, () => card('x', 400, ['big']))
    const small = (n: number) => Array.from({ length: n }, () => card('x', 100, ['small']))
    const mid = (n: number) => Array.from({ length: n }, () => card('x', 300, ['mid']))
    const g = detectCandidates(page(...small(2), ...big(2), ...mid(2)), { maxGroups: 2 })
    expect(g.map(x => x.name)).toEqual(['big', 'mid'])
  })

  it('撞名時加 2', () => {
    const b = [card('x', 300, ['hero']), card('y', 300, ['hero'])]
    // 沒 class 的 div 回 'div' → 'Component'；兩群同名（寬度差 > 30% 分成兩群）
    const noCls = (w: number) => raw({
      rect: { x: 0, y: 0, width: w, height: 100 }, style: { 'background-color': 'red' },
      children: [txt('t', { tag: 'span' })],
    })
    const g = detectCandidates(page(noCls(300), noCls(300), noCls(900), noCls(900), ...b))
    expect(g.map(x => x.name).sort()).toEqual(['Component', 'Component 2', 'hero'].sort())
  })

  it('dataComponent > dataName > layerName', () => {
    const mk = () => { const c = card('A'); c.dataName = 'N'; c.dataComponent = 'Hero Card'; return c }
    expect(detectCandidates(page(mk(), mk()))[0]!.name).toBe('Hero Card')
  })

  it('沒有 class 的 inline-style HTML（同事的樣本）也能靠 tag + 版面樣式成群', () => {
    const item = (t: string, dir: string) => raw({
      tag: 'div', rect: { x: 0, y: 0, width: 300, height: 120 },
      style: { 'display': 'flex', 'flex-direction': dir, 'background-color': 'rgb(240,240,240)' },
      children: [txt(t, { tag: 'span' }), txt(t, { tag: 'span' })],
    })
    const g = detectCandidates(page(item('a', 'column'), item('b', 'column'), item('c', 'row')))
    expect(g).toHaveLength(1)
    expect(g[0]!.nodes).toHaveLength(2)
    expect(g[0]!.name).toBe('Component')
  })
})

describe('signature', () => {
  it('layoutSignature 忽略文字 / 尺寸 / 顏色，12 碼 hex', () => {
    const a = card('A', 300)
    const b = card('B', 500)
    expect(layoutSignature(a)).toBe(layoutSignature(b))
    expect(layoutSignature(a)).toMatch(/^[0-9a-f]{12}$/)
  })
  it('layoutSignature 看 display / grid 欄數；pairingSignature 不看', () => {
    const g3 = raw({ style: { 'display': 'grid', 'grid-template-columns': '100px 100px 100px' } })
    const g2 = raw({ style: { 'display': 'grid', 'grid-template-columns': '100px 100px' } })
    const gr = raw({ style: { 'display': 'grid', 'grid-template-columns': 'repeat(2, minmax(0px, 1fr))' } })
    expect(layoutSignature(g3)).not.toBe(layoutSignature(g2))
    expect(layoutSignature(gr)).toBe(layoutSignature(g2))
    expect(pairingSignature(g3)).toBe(pairingSignature(g2))
  })
})

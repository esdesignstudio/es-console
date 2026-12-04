import { describe, it, expect } from 'vitest'
import { pruneTree, hasVisuals } from '~~/layers/tools/server/utils/figmaCapture/prune'
import { layerName } from '~~/layers/tools/server/utils/figmaCapture/naming'
import { raw } from './helpers'

const R = { x: 0, y: 0, width: 100, height: 20 }

describe('pruneTree', () => {
  it('壓平 wrapper 並併入父層 class', () => {
    const leaf = raw({ id: 3, tag: 'p', text: { characters: 'hi', runs: [] }, rect: R })
    const tree = raw({ id: 1, classList: ['card'], rect: R, children: [raw({ id: 2, rect: R, children: [leaf] })] })
    const out = pruneTree(tree, 1440)
    expect(out.id).toBe(3)
    expect(layerName(out)).toBe('p.card')
  })
  it('不改原樹', () => {
    const leaf = raw({ id: 3, text: { characters: 'hi', runs: [] }, rect: R })
    const tree = raw({ id: 1, rect: R, children: [raw({ id: 2, rect: R, children: [leaf] })] })
    pruneTree(tree, 1440)
    expect(tree.children[0]!.id).toBe(2)
  })
  it('裁掉 overflow hidden 外的節點', () => {
    const clipped = raw({ id: 10, style: { overflow: 'hidden' }, rect: { x: 0, y: 0, width: 300, height: 200 }, children: [
      raw({ id: 11, rect: { x: 0, y: 0, width: 300, height: 200 }, style: { 'background-color': 'rgb(255, 0, 0)' } }),
      raw({ id: 12, rect: { x: 300, y: 0, width: 300, height: 200 }, style: { 'background-color': 'rgb(0, 0, 255)' } }),
    ] })
    expect(pruneTree(clipped, 1440).children.map(c => c.id)).toEqual([11])
  })
  it('移除 opacity 0', () => {
    const t = raw({ id: 20, children: [raw({ id: 21, style: { opacity: '0' }, text: { characters: 'x', runs: [] } })] })
    expect(pruneTree(t, 1440).children).toEqual([])
  })
  it('移除 display:none 與 visibility:hidden', () => {
    const t = raw({ rect: R, children: [
      raw({ rect: R, style: { display: 'none' }, text: { characters: 'a', runs: [] } }),
      raw({ rect: R, style: { visibility: 'hidden' }, text: { characters: 'b', runs: [] } }),
    ] })
    expect(pruneTree(t, 1440).children).toEqual([])
  })
  it('移除頁面寬度外的節點', () => {
    const t = raw({ rect: R, children: [
      raw({ rect: { x: 1440, y: 0, width: 50, height: 20 }, text: { characters: 'a', runs: [] } }),
      raw({ rect: { x: -60, y: 0, width: 50, height: 20 }, text: { characters: 'b', runs: [] } }),
    ] })
    expect(pruneTree(t, 1440).children).toEqual([])
  })
  it('零尺寸且無可見子孫移除，無視覺葉節點移除', () => {
    const t = raw({ rect: R, children: [
      raw({ rect: { x: 0, y: 0, width: 0, height: 20 }, text: { characters: 'a', runs: [] } }),
      raw({ rect: R }),
    ] })
    expect(pruneTree(t, 1440).children).toEqual([])
  })
  it('0×0 wrapper 內的 fixed header 保留（D2）', () => {
    const header = raw({ id: 31, tag: 'header', classList: ['header'], rect: { x: 0, y: 0, width: 1440, height: 80 },
      style: { 'position': 'fixed', 'background-color': 'rgb(255, 255, 255)' } })
    const wrapper = raw({ id: 30, rect: { x: 0, y: 0, width: 0, height: 0 }, children: [header] })
    const main = raw({ id: 32, rect: { x: 0, y: 0, width: 1440, height: 900 }, style: { 'background-color': 'rgb(0, 0, 0)' } })
    const out = pruneTree(raw({ rect: { x: 0, y: 0, width: 1440, height: 900 }, children: [wrapper, main] }), 1440)
    const ids: number[] = []
    const visit = (n: typeof out) => { ids.push(n.id); n.children.forEach(visit) }
    visit(out)
    expect(ids).toContain(31)
    const kept = out.children.find(c => c.id === 31 || c.id === 30)!
    const h = kept.id === 31 ? kept : kept.children[0]!
    expect(h.rect).toEqual({ x: 0, y: 0, width: 1440, height: 80 })
  })
  it('完全在畫面外、子孫也都在畫面外的節點移除', () => {
    const off = raw({ id: 40, rect: { x: 1500, y: 0, width: 300, height: 100 }, style: { 'background-color': 'rgb(1, 2, 3)' }, children: [
      raw({ id: 41, rect: { x: 1500, y: 0, width: 100, height: 20 }, text: { characters: 'a', runs: [] } }),
      raw({ id: 42, rect: { x: 1600, y: 0, width: 0, height: 0 }, children: [
        raw({ id: 43, rect: { x: 1600, y: 0, width: 50, height: 20 }, style: { 'background-color': 'rgb(1, 2, 3)' } }),
      ] }),
    ] })
    const left = raw({ id: 44, rect: { x: -300, y: 0, width: 200, height: 100 }, style: { 'background-color': 'rgb(1, 2, 3)' } })
    expect(pruneTree(raw({ rect: R, children: [off, left] }), 1440).children).toEqual([])
  })
  it('有 padding 或半透明的 wrapper 不壓平', () => {
    const leaf = () => raw({ tag: 'p', text: { characters: 'hi', runs: [] }, rect: R })
    const padded = raw({ id: 1, rect: R, style: { 'padding-top': '4px' }, children: [leaf()] })
    expect(pruneTree(padded, 1440).id).toBe(1)
    const faded = raw({ id: 2, rect: R, style: { opacity: '0.5' }, children: [leaf()] })
    expect(pruneTree(faded, 1440).id).toBe(2)
  })
})

describe('hasVisuals', () => {
  it('各種視覺來源', () => {
    expect(hasVisuals(raw())).toBe(false)
    expect(hasVisuals(raw({ style: { 'background-color': 'rgb(1, 2, 3)' } }))).toBe(true)
    expect(hasVisuals(raw({ style: { 'background-image': 'url(a.png)' } }))).toBe(true)
    expect(hasVisuals(raw({ style: { 'border-left-width': '1px' } }))).toBe(true)
    expect(hasVisuals(raw({ style: { 'box-shadow': 'rgba(0, 0, 0, 0.1) 0px 1px 2px 0px' } }))).toBe(true)
    expect(hasVisuals(raw({ svg: '<svg/>' }))).toBe(true)
    expect(hasVisuals(raw({ image: { imageId: 'x', objectFit: 'fill' } }))).toBe(true)
  })
})

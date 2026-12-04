import { describe, it, expect } from 'vitest'
import type { DrawLayout, Rect } from '~~/layers/tools/shared/figma-capture/types'
import { inferLayout, inferSizing, isOutOfFlow, reproducesLayout } from '~~/layers/tools/server/utils/figmaCapture/layout'
import { raw } from './helpers'

const box = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height })
const flex = (extra: Record<string, string> = {}) => ({ display: 'flex', 'flex-direction': 'row', 'justify-content': 'normal', 'align-items': 'normal', 'flex-wrap': 'nowrap', ...extra })

/** flex row、gap 16、置中；父層在 (0,100) 1000x200 */
function centeredRow() {
  const children = [
    raw({ rect: box(284, 180, 100, 40) }),
    raw({ rect: box(400, 160, 200, 80) }),
    raw({ rect: box(616, 170, 100, 60) }),
  ]
  const parent = raw({ rect: box(0, 100, 1000, 200), style: flex({ 'justify-content': 'center', 'align-items': 'center' }), children })
  return { parent, children }
}

describe('isOutOfFlow', () => {
  it('absolute / fixed / float 為 out-of-flow', () => {
    expect(isOutOfFlow(raw({ style: { position: 'absolute' } }))).toBe(true)
    expect(isOutOfFlow(raw({ style: { position: 'fixed' } }))).toBe(true)
    expect(isOutOfFlow(raw({ style: { float: 'left' } }))).toBe(true)
    expect(isOutOfFlow(raw({ style: { position: 'relative', float: 'none' } }))).toBe(false)
    expect(isOutOfFlow(raw({ style: { position: 'sticky' } }))).toBe(false)
  })
})

describe('inferLayout', () => {
  it('flex row、gap 16、置中', () => {
    const { parent, children } = centeredRow()
    const out = inferLayout(parent, children)
    expect(out).not.toBeNull()
    expect(out!.layout).toMatchObject({ mode: 'HORIZONTAL', gap: 16, primaryAlign: 'CENTER', counterAlign: 'CENTER', wrap: false })
    expect(out!.layout.padding).toEqual([60, 284, 60, 284])
    expect(out!.spacers).toEqual([])
    expect(out!.order).toEqual([0, 1, 2])
  })

  it('block 流，間距 24 / 40（40 < 2×24，spacer 會是負值）→ gap 0、每個間距都放 spacer', () => {
    const children = [
      raw({ rect: box(0, 0, 800, 50) }),
      raw({ rect: box(0, 74, 800, 50) }),
      raw({ rect: box(0, 164, 800, 50) }),
    ]
    const parent = raw({ rect: box(0, 0, 800, 300), children })
    const out = inferLayout(parent, children)
    expect(out).not.toBeNull()
    expect(out!.layout).toMatchObject({ mode: 'VERTICAL', gap: 0, counterAlign: 'MIN', wrap: false })
    expect(out!.layout.padding).toEqual([0, 0, 86, 0])
    expect(out!.spacers).toEqual([{ beforeIndex: 1, size: 24 }, { beforeIndex: 2, size: 40 }])
  })

  it('block 流，間距 20 / 60 → gap 20、index 2 前放 20 的 spacer（spacer 兩側各一個 gap）', () => {
    const children = [
      raw({ rect: box(0, 0, 800, 50) }),
      raw({ rect: box(0, 70, 800, 50) }),
      raw({ rect: box(0, 180, 800, 50) }),
    ]
    const parent = raw({ rect: box(0, 0, 800, 230), children })
    const out = inferLayout(parent, children)
    expect(out).not.toBeNull()
    expect(out!.layout).toMatchObject({ mode: 'VERTICAL', gap: 20 })
    expect(out!.spacers).toEqual([{ beforeIndex: 2, size: 20 }])
  })

  it('間距差 ≤ 1px 不放 spacer', () => {
    const children = [
      raw({ rect: box(0, 0, 800, 50) }),
      raw({ rect: box(0, 70, 800, 50) }),
      raw({ rect: box(0, 140.5, 800, 50) }),
    ]
    const parent = raw({ rect: box(0, 0, 800, 190.5), children })
    const out = inferLayout(parent, children)
    expect(out!.layout.gap).toBe(20)
    expect(out!.spacers).toEqual([])
  })

  it('block 流子節點水平置中 → counterAlign CENTER', () => {
    const children = [
      raw({ rect: box(0, 0, 800, 50) }),
      raw({ rect: box(200, 60, 400, 50) }),
    ]
    const parent = raw({ rect: box(0, 0, 800, 110), children })
    expect(inferLayout(parent, children)!.layout.counterAlign).toBe('CENTER')
  })

  it('block 流子節點靠右 → counterAlign MAX', () => {
    const children = [
      raw({ rect: box(0, 0, 800, 50) }),
      raw({ rect: box(500, 60, 300, 50) }),
    ]
    const parent = raw({ rect: box(0, 0, 800, 110), children })
    expect(inferLayout(parent, children)!.layout.counterAlign).toBe('MAX')
  })

  it('block 流左緣不一致（非置中、非靠右）→ null', () => {
    const children = [
      raw({ rect: box(0, 0, 800, 50) }),
      raw({ rect: box(100, 60, 300, 50) }),
    ]
    const parent = raw({ rect: box(0, 0, 800, 110), children })
    expect(inferLayout(parent, children)).toBeNull()
  })

  it('flex-direction: row-reverse 反轉子節點順序', () => {
    const children = [
      raw({ rect: box(220, 0, 100, 40) }),
      raw({ rect: box(110, 0, 100, 40) }),
      raw({ rect: box(0, 0, 100, 40) }),
    ]
    const parent = raw({ rect: box(0, 0, 320, 40), style: flex({ 'flex-direction': 'row-reverse' }), children })
    const out = inferLayout(parent, children)
    expect(out).not.toBeNull()
    expect(out!.order).toEqual([2, 1, 0])
    expect(out!.layout).toMatchObject({ mode: 'HORIZONTAL', gap: 10 })
  })

  it('flex wrap 卡片 6 張 3 欄', () => {
    const children = [0, 1, 2, 3, 4, 5].map(i => raw({ rect: box((i % 3) * 320, Math.floor(i / 3) * 232, 300, 200) }))
    const parent = raw({ rect: box(0, 0, 1000, 600), style: flex({ 'flex-wrap': 'wrap' }), children })
    const out = inferLayout(parent, children)
    expect(out).not.toBeNull()
    expect(out!.layout).toMatchObject({ mode: 'HORIZONTAL', wrap: true, gap: 20, counterGap: 32 })
    expect(out!.layout.padding).toEqual([0, 60, 168, 0])
    expect(out!.spacers).toEqual([])
  })

  it('flex-wrap: wrap 但實際只排成一列 → 不開 wrap（避免小數誤差把最後一個擠到下一列）', () => {
    // teamt5 header：241.3 + 887.4 + 311.4 = 1440.1，在 Figma 開 wrap 會把最後一個擠下去
    const children = [
      raw({ rect: box(0, 0, 241.3, 78) }),
      raw({ rect: box(241.3, 0, 887.4, 78) }),
      raw({ rect: box(1128.7, 0, 311.4, 78) }),
    ]
    const parent = raw({ rect: box(0, 0, 1440, 78), style: flex({ 'flex-wrap': 'wrap' }), children })
    const out = inferLayout(parent, children)
    expect(out).not.toBeNull()
    expect(out!.layout).toMatchObject({ mode: 'HORIZONTAL', wrap: false })
  })

  it('grid 等寬逐列對齊 → HORIZONTAL wrap', () => {
    const children = [0, 1, 2, 3].map(i => raw({ rect: box((i % 2) * 520, Math.floor(i / 2) * 140, 500, 100) }))
    const parent = raw({ rect: box(0, 0, 1020, 240), style: { display: 'grid' }, children })
    const out = inferLayout(parent, children)
    expect(out).not.toBeNull()
    expect(out!.layout).toMatchObject({ mode: 'HORIZONTAL', wrap: true, gap: 20, counterGap: 40 })
  })

  it('flex space-between → SPACE_BETWEEN、gap 0', () => {
    const children = [
      raw({ rect: box(0, 0, 100, 40) }),
      raw({ rect: box(450, 0, 100, 40) }),
      raw({ rect: box(900, 0, 100, 40) }),
    ]
    const parent = raw({ rect: box(0, 0, 1000, 40), style: flex({ 'justify-content': 'space-between' }), children })
    const out = inferLayout(parent, children)
    expect(out!.layout).toMatchObject({ primaryAlign: 'SPACE_BETWEEN', gap: 0 })
    expect(out!.spacers).toEqual([])
  })

  it('單一子節點 → gap 0 的 layout', () => {
    const children = [raw({ rect: box(20, 30, 100, 40) })]
    const parent = raw({ rect: box(0, 0, 200, 100), children })
    const out = inferLayout(parent, children)
    expect(out).not.toBeNull()
    expect(out!.layout).toMatchObject({ mode: 'VERTICAL', gap: 0, counterAlign: 'MIN' })
    expect(out!.layout.padding).toEqual([30, 80, 30, 20])
    expect(out!.order).toEqual([0])
  })

  it('無子節點 → padding 取 CSS padding', () => {
    const parent = raw({ rect: box(0, 0, 200, 100), style: flex({ 'flex-direction': 'column', 'padding-top': '8px', 'padding-left': '12px' }) })
    const out = inferLayout(parent, [])
    expect(out!.layout).toMatchObject({ mode: 'VERTICAL', gap: 0 })
    expect(out!.layout.padding).toEqual([8, 0, 0, 12])
  })

  it('兩個子節點重疊的 block → null', () => {
    const children = [raw({ rect: box(0, 0, 800, 100) }), raw({ rect: box(0, 50, 800, 100) })]
    const parent = raw({ rect: box(0, 0, 800, 200), children })
    expect(inferLayout(parent, children)).toBeNull()
  })

  it('子節點超出父層 → null', () => {
    const children = [raw({ rect: box(-20, 0, 840, 100) })]
    const parent = raw({ rect: box(0, 0, 800, 200), children })
    expect(inferLayout(parent, children)).toBeNull()
  })

  it('grid 不等寬（2fr 1fr）→ null', () => {
    const children = [raw({ rect: box(0, 0, 600, 100) }), raw({ rect: box(620, 0, 300, 100) })]
    const parent = raw({ rect: box(0, 0, 920, 100), style: { display: 'grid' }, children })
    expect(inferLayout(parent, children)).toBeNull()
  })

  it('不支援的 display（inline）→ null', () => {
    const children = [raw({ rect: box(0, 0, 10, 10) })]
    const parent = raw({ rect: box(0, 0, 10, 10), style: { display: 'inline' }, children })
    expect(inferLayout(parent, children)).toBeNull()
  })

  it('flex 子節點位置與 CSS 方向不符（order 屬性打亂）→ null', () => {
    const children = [raw({ rect: box(110, 0, 100, 40) }), raw({ rect: box(0, 0, 100, 40) })]
    const parent = raw({ rect: box(0, 0, 210, 40), style: flex(), children })
    expect(inferLayout(parent, children)).toBeNull()
  })
})

describe('reproducesLayout', () => {
  it('量測一致 → true；某子節點 x 偏移 5px → false', () => {
    const { parent, children } = centeredRow()
    const { layout, spacers } = inferLayout(parent, children)!
    expect(reproducesLayout(parent, children, layout, spacers)).toBe(true)
    const shifted = children.map((c, i) => (i === 1 ? { ...c, rect: { ...c.rect, x: c.rect.x + 5 } } : c))
    expect(reproducesLayout(parent, shifted, layout, spacers)).toBe(false)
  })

  it('spacer 是實體子節點：兩側各吃一次 gap', () => {
    // 間距 40 = gap 10 + spacer 20 + gap 10
    const children = [raw({ rect: box(0, 0, 100, 50) }), raw({ rect: box(0, 90, 100, 50) })]
    const parent = raw({ rect: box(0, 0, 100, 140), children })
    const layout: DrawLayout = { mode: 'VERTICAL', gap: 10, padding: [0, 0, 0, 0], primaryAlign: 'MIN', counterAlign: 'MIN', wrap: false, counterGap: 0 }
    expect(reproducesLayout(parent, children, layout, [{ beforeIndex: 1, size: 20 }])).toBe(true)
    expect(reproducesLayout(parent, children, layout, [{ beforeIndex: 1, size: 30 }])).toBe(false)
    expect(reproducesLayout(parent, children, layout, [])).toBe(false)
  })

  it('wrap：放不下時換列', () => {
    const children = [raw({ rect: box(0, 0, 300, 100) }), raw({ rect: box(320, 0, 300, 100) }), raw({ rect: box(0, 120, 300, 100) })]
    const parent = raw({ rect: box(0, 0, 620, 220), children })
    const layout: DrawLayout = { mode: 'HORIZONTAL', gap: 20, padding: [0, 0, 0, 0], primaryAlign: 'MIN', counterAlign: 'MIN', wrap: true, counterGap: 20 }
    expect(reproducesLayout(parent, children, layout, [])).toBe(true)
    expect(reproducesLayout(parent, children, { ...layout, counterGap: 30 }, [])).toBe(false)
  })
})

describe('inferSizing', () => {
  const vLayout: DrawLayout = { mode: 'VERTICAL', gap: 0, padding: [0, 120, 0, 120], primaryAlign: 'MIN', counterAlign: 'MIN', wrap: false, counterGap: 0 }
  const hLayout: DrawLayout = { ...vLayout, mode: 'HORIZONTAL', padding: [0, 0, 0, 0] }

  it('VERTICAL 父層內容寬 1200、子節點寬 1200 → h FILL', () => {
    const child = raw({ rect: box(120, 0, 1200, 300) })
    const parent = raw({ rect: box(0, 0, 1440, 300), children: [child] })
    expect(inferSizing(child, parent, vLayout, null)).toEqual({ h: 'FILL', v: 'FIXED' })
  })

  it('文字節點 → FIXED / HUG', () => {
    const child = raw({ rect: box(120, 0, 1200, 40), text: { characters: 'hi', runs: [] } })
    const parent = raw({ rect: box(0, 0, 1440, 40), children: [child] })
    expect(inferSizing(child, parent, vLayout, null)).toEqual({ h: 'FIXED', v: 'HUG' })
  })

  it('父層無 layout → 一律 FIXED', () => {
    const child = raw({ rect: box(0, 0, 100, 40), text: { characters: 'hi', runs: [] } })
    const parent = raw({ rect: box(0, 0, 100, 40), children: [child] })
    expect(inferSizing(child, parent, null, null)).toEqual({ h: 'FIXED', v: 'FIXED' })
  })

  it('HORIZONTAL 父層、flex-grow > 0 → h FILL', () => {
    const a = raw({ rect: box(0, 0, 200, 40) })
    const b = raw({ rect: box(200, 0, 800, 40), style: { 'flex-grow': '1' } })
    const parent = raw({ rect: box(0, 0, 1000, 40), children: [a, b] })
    expect(inferSizing(b, parent, hLayout, null).h).toBe('FILL')
    expect(inferSizing(a, parent, hLayout, null).h).toBe('FIXED')
  })

  it('HORIZONTAL 父層、多個 flex-grow 子節點寬度不同（Figma 會均分）→ FIXED', () => {
    const a = raw({ rect: box(0, 0, 300, 40), style: { 'flex-grow': '1' } })
    const b = raw({ rect: box(300, 0, 700, 40), style: { 'flex-grow': '1' } })
    const parent = raw({ rect: box(0, 0, 1000, 40), children: [a, b] })
    expect(inferSizing(a, parent, hLayout, null).h).toBe('FIXED')
  })

  it('子節點本身有 layout 且尺寸 = padding + 內容 → HUG', () => {
    const inner = raw({ rect: box(10, 10, 80, 20) })
    const child = raw({ rect: box(0, 0, 100, 40), children: [inner] })
    const parent = raw({ rect: box(0, 0, 500, 40), children: [child] })
    const childLayout: DrawLayout = { ...hLayout, padding: [10, 10, 10, 10] }
    expect(inferSizing(child, parent, hLayout, childLayout)).toEqual({ h: 'HUG', v: 'HUG' })
  })

  it('子節點有 layout 但其子節點會 FILL 該軸 → 不 HUG（避免 HUG 父層包 FILL 子層）', () => {
    const inner = raw({ rect: box(0, 0, 100, 20) })
    const child = raw({ rect: box(0, 0, 100, 20), children: [inner] })
    const parent = raw({ rect: box(0, 0, 500, 20), children: [child] })
    const childLayout: DrawLayout = { ...vLayout, padding: [0, 0, 0, 0] }
    expect(inferSizing(child, parent, hLayout, childLayout)).toEqual({ h: 'FIXED', v: 'HUG' })
  })
})

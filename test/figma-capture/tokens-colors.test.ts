import { describe, expect, it } from 'vitest'
import type { DrawEffect, DrawFrame, DrawNode, DrawPaint, DrawText, RGBA } from '~~/layers/tools/shared/figma-capture/types'
import { assignColorTokens, hueName } from '~~/layers/tools/server/utils/figmaCapture/tokens/colors'
import { oklabDistance } from '~~/layers/tools/server/utils/figmaCapture/tokens/colorMath'

const hex = (h: number, a = 1): RGBA => ({ r: (h >> 16) / 255, g: ((h >> 8) & 255) / 255, b: (h & 255) / 255, a })
const solid = (color: RGBA): DrawPaint => ({ type: 'SOLID', color })
const base = { x: 0, y: 0, width: 10, height: 10, opacity: 1, absolute: false, sizingH: 'FIXED', sizingV: 'FIXED', rawId: 0 } as const

function frame(o: { fills?: DrawPaint[]; strokes?: DrawPaint[]; effects?: DrawEffect[]; children?: DrawNode[] } = {}): DrawFrame {
  return { ...base, name: 'f', kind: 'frame', layout: null, fills: o.fills ?? [], strokes: o.strokes ?? [], strokeWeights: [0, 0, 0, 0], radii: [0, 0, 0, 0], effects: o.effects ?? [], clip: false, children: o.children ?? [] }
}
function text(...colors: (RGBA | DrawPaint)[]): DrawText {
  return {
    ...base, name: 't', kind: 'text', characters: 'x', align: 'LEFT',
    runs: colors.map((c, i) => {
      const isPaint = 'type' in c
      return { start: i, end: i + 1, families: ['x'], weight: 400, italic: false, fontSize: 16, lineHeightPx: null, letterSpacingPx: 0, color: isPaint ? hex(0x000000) : c, ...(isPaint ? { paint: c } : {}), decoration: 'NONE', textCase: 'ORIGINAL' } as DrawText['runs'][number]
    }),
  }
}
const shadow = (color: RGBA): DrawEffect => ({ type: 'DROP_SHADOW', color, x: 0, y: 4, blur: 8, spread: 0 })

describe('assignColorTokens', () => {
  it('#333 / #343434 / #353535 合併成一個，代表色取次數最多的', () => {
    const root = frame({ children: [text(hex(0x333333)), text(hex(0x343434), hex(0x343434)), text(hex(0x353535))] })
    const { tokens } = assignColorTokens([root])
    expect(tokens.filter(t => t.uses.text > 0)).toHaveLength(1)
    expect(tokens[0]!.value.r).toBeCloseTo(0x34 / 255)
    expect(tokens[0]!.name).toBe('Text/Primary')
    expect(tokens[0]!.uses.text).toBe(4)
  })

  it('每個純色填色、外框、文字、陰影都寫回 colorToken，漸層不寫', () => {
    const grad: DrawPaint = { type: 'GRADIENT_LINEAR', angleDeg: 0, stops: [{ position: 0, color: hex(0xff0000) }, { position: 1, color: hex(0x0000ff) }] }
    const child = frame({ fills: [solid(hex(0xf5f5f5)), grad], strokes: [solid(hex(0xdddddd))], effects: [shadow(hex(0x000000, 0.2))], children: [text(hex(0x111111), grad)] })
    const root = frame({ fills: [solid(hex(0xffffff))], children: [child] })
    const { tokens } = assignColorTokens([root])
    const ids = new Set(tokens.map(t => t.id))
    expect(root.fills[0]).toHaveProperty('colorToken')
    expect(ids.has((child.fills[0] as { colorToken: string }).colorToken)).toBe(true)
    expect(child.fills[1]).not.toHaveProperty('colorToken')
    expect(ids.has((child.strokes[0] as { colorToken: string }).colorToken)).toBe(true)
    expect(ids.has(child.effects[0]!.colorToken!)).toBe(true)
    const t = child.children[0] as DrawText
    expect(ids.has(t.runs[0]!.colorToken!)).toBe(true)
    // 漸層字：不寫 colorToken，也不算 text 用途
    expect(t.runs[1]!.colorToken).toBeUndefined()
    expect(tokens.reduce((n, x) => n + x.uses.text, 0)).toBe(1)
  })

  it('半透明白色跟不透明白色分開，名稱帶百分比', () => {
    const root = frame({ fills: [solid(hex(0xffffff))], children: [frame({ fills: [solid(hex(0xffffff, 0.8))] })] })
    const names = assignColorTokens([root]).tokens.map(t => t.name)
    expect(names).toHaveLength(2)
    expect(names).toEqual(expect.arrayContaining(['Background/Page', 'Background/White 80%']))
  })

  it('不透明白在 Border 用途叫 Border/White', () => {
    const names = assignColorTokens([frame({ strokes: [solid(hex(0xffffff))] })]).tokens.map(t => t.name)
    expect(names).toEqual(['Border/White'])
  })

  it('Background 依亮度排序、Border 依次數', () => {
    const root = frame({
      fills: [solid(hex(0xffffff))],
      strokes: [solid(hex(0x999999)), solid(hex(0x999999)), solid(hex(0x444444))],
      children: [frame({ fills: [solid(hex(0xf0f0f0))] }), frame({ fills: [solid(hex(0xd0d0d0))] })],
    })
    const names = assignColorTokens([root]).tokens.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining(['Background/Page', 'Background/Surface', 'Background/Subtle', 'Border/Default', 'Border/Strong']))
  })

  it('只出現在陰影的歸 Shadow，半透明帶百分比', () => {
    const names = assignColorTokens([frame({ effects: [shadow(hex(0x000000, 0.2)), shadow(hex(0x222222, 0.5))] })]).tokens.map(t => t.name)
    expect(names).toHaveLength(2)
    expect(names.every(n => n.startsWith('Shadow/') && n.endsWith('%'))).toBe(true)
  })

  it('高彩度顏色歸 Brand，依色相取名，同名加序號', () => {
    const root = frame({ fills: [solid(hex(0x409b54)), solid(hex(0x409b54)), solid(hex(0x2e7d32)), solid(hex(0x00a89a))] })
    const names = assignColorTokens([root]).tokens.map(t => t.name)
    expect(names).toEqual(expect.arrayContaining(['Brand/Green-1', 'Brand/Green-2', 'Brand/Teal']))
  })

  it('#00a8b4（H≈204）歸 Brand/Teal', () => {
    const names = assignColorTokens([frame({ fills: [solid(hex(0x00a8b4))] })]).tokens.map(t => t.name)
    expect(names).toEqual(['Brand/Teal'])
  })

  it('超過 32 個就放寬門檻；放到 0.06 仍超過就回報 limitExceeded', () => {
    const many: RGBA[] = []
    for (let r = 0; r < 6; r++) for (let g = 0; g < 6; g++) for (let b = 0; b < 6; b++) many.push({ r: r / 5, g: g / 5, b: b / 5, a: 1 })
    const r = assignColorTokens([frame({ fills: many.map(solid) })])
    expect(r.limitExceeded).toBe(true)
    expect(r.tokens.length).toBeGreaterThan(32)

    const grays = Array.from({ length: 64 }, (_, i) => hex(i * 4 * 0x010101))
    const g = assignColorTokens([frame({ fills: grays.map(solid) })])
    expect(g.limitExceeded).toBe(false)
    expect(g.tokens.length).toBeLessThanOrEqual(32)
  })

  it('#000 與 #010101 當外框（沒合併）→ 名稱不重複', () => {
    const names = assignColorTokens([frame({ strokes: [solid(hex(0x000000))], children: [frame({ strokes: [solid(hex(0x010101))] })] })]).tokens.map(t => t.name)
    expect(names).toHaveLength(2)
    expect(new Set(names).size).toBe(2)
    expect(names).toEqual(['Border/Black', 'Border/Black 2'])
  })

  it('兩個半透明近黑陰影 → 名稱不重複', () => {
    const names = assignColorTokens([frame({ effects: [shadow(hex(0x000000, 0.1)), shadow(hex(0x010101, 0.1))] })]).tokens.map(t => t.name)
    expect(names).toHaveLength(2)
    expect(new Set(names).size).toBe(2)
  })

  it('hueName：H = 360 也有名字', () => {
    expect(hueName(360)).toBe('Pink')
    expect(hueName(0)).toBe('Pink')
    expect(hueName(200)).toBe('Teal')
  })

  it('沒有任何顏色 → 空陣列', () => {
    expect(assignColorTokens([frame()]).tokens).toEqual([])
    expect(assignColorTokens([frame()]).limitExceeded).toBe(false)
  })

  it('oklabDistance(#333, #343434) < 0.02、(#333, #444) > 0.02', () => {
    expect(oklabDistance(hex(0x333333), hex(0x343434))).toBeLessThan(0.02)
    expect(oklabDistance(hex(0x333333), hex(0x444444))).toBeGreaterThan(0.02)
  })
})

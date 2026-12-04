import { describe, expect, it } from 'vitest'
import type { DrawFrame, DrawNode, DrawText, DrawTextRun } from '~~/layers/tools/shared/figma-capture/types'
import { assignTextStyles } from '~~/layers/tools/server/utils/figmaCapture/tokens/typography'

const base = { x: 0, y: 0, width: 10, height: 10, opacity: 1, absolute: false, sizingH: 'FIXED', sizingV: 'FIXED', rawId: 0 } as const
const black = { r: 0, g: 0, b: 0, a: 1 }

function frame(children: DrawNode[]): DrawFrame {
  return { ...base, name: 'f', kind: 'frame', layout: null, fills: [], strokes: [], strokeWeights: [0, 0, 0, 0], radii: [0, 0, 0, 0], effects: [], clip: false, children }
}
interface T { chars?: string; size?: number; lh?: number | null; weight?: number; tag?: string; family?: string; ls?: number; italic?: boolean }
function text(o: T): DrawText {
  const characters = o.chars ?? 'Hello world'
  const run: DrawTextRun = {
    start: 0, end: characters.length, families: [o.family ?? 'Inter'], weight: o.weight ?? 400, italic: o.italic ?? false,
    fontSize: o.size ?? 16, lineHeightPx: o.lh === undefined ? null : o.lh, letterSpacingPx: o.ls ?? 0, color: black, decoration: 'NONE', textCase: 'ORIGINAL',
  }
  return { ...base, name: 't', kind: 'text', characters, runs: [run], align: 'LEFT', ...(o.tag ? { tag: o.tag } : {}) }
}
const styleOf = (t: DrawText, r: ReturnType<typeof assignTextStyles>) => r.textStyles.find(s => s.id === t.runs[0]!.textStyle)!

describe('assignTextStyles', () => {
  it('h1 桌機 48 / 手機 32 靠文字內容配成同一個樣式 Heading/H1', () => {
    const dh = text({ chars: '我們的服務', size: 48, lh: 58, weight: 700, tag: 'h1' })
    const mh = text({ chars: '我們的服務', size: 32, lh: 40, weight: 700, tag: 'h1' })
    const d = frame([dh, text({ chars: 'Some long paragraph text here', size: 16, lh: 24 })])
    const m = frame([mh, text({ chars: 'Some long paragraph text here', size: 14, lh: 22 })])
    const r = assignTextStyles([{ viewport: 'desktop', root: d }, { viewport: 'mobile', root: m }])
    const h1 = r.textStyles.find(s => s.name === 'Heading/H1')!
    const t = r.typography.find(x => x.id === h1.typography)!
    expect(t.desktop.size).toBe(48)
    expect(t.mobile.size).toBe(32)
    expect(t.desktop.lineHeight).toBe(58)
    expect(t.mobile.lineHeight).toBe(40)
    expect(styleOf(dh, r)).toBe(h1)
    expect(styleOf(mh, r)).toBe(h1)
    expect(h1.sample).toBe('我們的服務')
    expect(h1.id).toMatch(/^s\d+$/)
    expect(t.id).toMatch(/^t\d+$/)
    expect(t.name).toBe(h1.name)
  })

  it('文字內容對不上的依字級排序配對', () => {
    const d = frame([text({ chars: 'aaaa one', size: 20 }), text({ chars: 'bbbb two', size: 16 })])
    const m = frame([text({ chars: 'cccc three', size: 18 }), text({ chars: 'dddd four', size: 14 })])
    const r = assignTextStyles([{ viewport: 'desktop', root: d }, { viewport: 'mobile', root: m }])
    const sizes = r.typography.map(t => [t.desktop.size, t.mobile.size]).sort((a, b) => b[0]! - a[0]!)
    expect(sizes).toEqual([[20, 18], [16, 14]])
  })

  it('字級差 1px、行高差 2px 的合併；每個 run 都寫回 textStyle', () => {
    const a = text({ chars: 'aaaaaaaaaa', size: 16, lh: 24 })
    const b = text({ chars: 'bbb', size: 17, lh: 26 })
    const c = text({ chars: 'ccc', size: 16, lh: 24, weight: 700 })   // 字重不同不併
    const r = assignTextStyles([{ viewport: 'desktop', root: frame([a, b, c]) }])
    expect(r.textStyles).toHaveLength(2)
    expect(a.runs[0]!.textStyle).toBe(b.runs[0]!.textStyle)
    expect(c.runs[0]!.textStyle).toBeDefined()
    expect(c.runs[0]!.textStyle).not.toBe(a.runs[0]!.textStyle)
    expect(r.typography.find(t => t.id === styleOf(a, r).typography)!.desktop).toEqual({ size: 16, lineHeight: 24 })
  })

  it('同一個 viewport 的多個項目合在一起分群', () => {
    const a = text({ chars: 'aaaa', size: 16 })
    const b = text({ chars: 'bbbb', size: 16 })
    const r = assignTextStyles([{ viewport: 'desktop', root: frame([a]) }, { viewport: 'desktop', root: frame([b]) }])
    expect(r.textStyles).toHaveLength(1)
    expect(a.runs[0]!.textStyle).toBe(b.runs[0]!.textStyle)
  })

  it('超過 12 群時放寬到 ≤ 12', () => {
    const nodes = Array.from({ length: 30 }, (_, i) => text({ chars: `text ${i}`, size: 12 + i }))
    const r = assignTextStyles([{ viewport: 'desktop', root: frame(nodes) }])
    expect(r.textStyles.length).toBeLessThanOrEqual(12)
    expect(r.textStyles.length).toBeGreaterThan(1)
    for (const n of nodes) expect(n.runs[0]!.textStyle).toBeDefined()
  })

  it('只有手機：兩個 mode 數值相同', () => {
    const m = frame([text({ size: 28, lh: 36 }), text({ size: 14, lh: 20 })])
    const r = assignTextStyles([{ viewport: 'mobile', root: m }])
    expect(r.typography).toHaveLength(2)
    for (const t of r.typography) expect(t.desktop).toEqual(t.mobile)
    expect(r.typography.map(t => t.mobile.size).sort()).toEqual([14, 28])
  })

  it('粗體的 a / button 取 Label/Button；名稱不重複', () => {
    const d = frame([
      text({ chars: 'Buy now', size: 14, weight: 600, tag: 'button' }),
      text({ chars: 'Learn more', size: 13, weight: 700, tag: 'a' }),
      text({ chars: 'Title', size: 40, weight: 700, tag: 'h2' }),
      text({ chars: 'Sub', size: 30, weight: 700, tag: 'h2' }),
      text({ chars: 'Body copy goes here', size: 16 }),
      text({ chars: 'Small print', size: 12 }),
    ])
    const r = assignTextStyles([{ viewport: 'desktop', root: d }])
    const names = r.textStyles.map(s => s.name)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toEqual(expect.arrayContaining(['Heading/H2', 'Heading/H3', 'Label/Button', 'Label/Button 2']))
  })

  it('其餘依字級取 Display / Body / Caption', () => {
    const d = frame([40, 20, 16, 14, 12, 9].map(size => text({ chars: `t${size}`, size })))
    const names = assignTextStyles([{ viewport: 'desktop', root: d }]).textStyles.map(s => s.name)
    expect(names).toEqual(['Display', 'Body/Large', 'Body/Regular', 'Body/Small', 'Caption', 'Caption 2'])
  })

  it('沒有文字 → 兩個空陣列', () => {
    const r = assignTextStyles([{ viewport: 'desktop', root: frame([frame([])]) }])
    expect(r).toEqual({ typography: [], textStyles: [] })
  })
})

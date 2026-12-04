import { beforeEach, describe, expect, it } from 'vitest'
import type { CaptureDoc, DrawFrame, DrawInstance, DrawNode, DrawTextRun, RawNode, ViewportCapture } from '~~/layers/tools/shared/figma-capture/types'
import { toDrawDocV2 } from '~~/layers/tools/server/utils/figmaCapture/toDrawV2'
import { toDrawDoc } from '~~/layers/tools/server/utils/figmaCapture/toDraw'
import { raw, resetRawId } from './helpers'

const textStyle = { 'font-family': '"Noto Sans TC", sans-serif', 'font-size': '32px', 'font-weight': '700', 'line-height': '40px', color: 'rgb(0, 0, 0)', 'letter-spacing': 'normal' }

function vp(root: RawNode): ViewportCapture {
  return { viewport: 'desktop', width: 1440, pageHeight: 1000, pageBackground: 'rgb(255, 255, 255)', fonts: [], root, ok: true }
}
const doc = (root: RawNode): CaptureDoc => ({ schemaVersion: 1, url: 'https://x.test', capturedAt: 'now', viewports: { desktop: vp(root) }, images: {} })
const walk = (n: DrawNode, fn: (n: DrawNode) => void) => { fn(n); if (n.kind === 'frame') n.children.forEach(c => walk(c, fn)) }

function withText(): CaptureDoc {
  const h = raw({ tag: 'h2', rect: { x: 0, y: 0, width: 600, height: 40 }, style: textStyle, text: { characters: 'Hello', runs: [{ start: 0, end: 5, style: {} }] } })
  const box = raw({ tag: 'div', rect: { x: 0, y: 40, width: 200, height: 100 }, style: { 'background-color': 'rgb(255, 0, 0)' } })
  return doc(raw({ tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 1000 }, children: [h, box] }))
}

beforeEach(resetRawId)

describe('toDrawDocV2', () => {
  it('styles: true → 有 tokens，且每個 SOLID paint 都有 colorToken', () => {
    const out = toDrawDocV2(withText(), { styles: true, components: false })
    expect(out.version).toBe(2)
    expect(out.tokens!.colors.length).toBeGreaterThan(0)
    expect(out.tokens!.textStyles.length).toBe(1)
    expect(typeof out.tokens!.colorLimitExceeded).toBe('boolean')
    let solids = 0
    for (const p of out.pages) walk(p.root, (n) => {
      for (const f of n.fills ?? []) if (f.type === 'SOLID' && f.color.a > 0) { solids++; expect(f.colorToken).toBeTruthy() }
    })
    expect(solids).toBeGreaterThan(0)
  })

  it('styles: false → 沒有 tokens 欄位，節點也沒有 colorToken / textStyle', () => {
    const d = withText()
    const out = toDrawDocV2(d, { styles: false, components: false })
    expect(out.version).toBe(2)
    expect('tokens' in out).toBe(false)
    expect(JSON.stringify(out)).not.toMatch(/colorToken|"textStyle"/)
    const { version, ...rest } = out
    expect(rest).toEqual(toDrawDoc(d))
  })

  it('完全沒有文字的頁面 → tokens.typography 與 textStyles 為空陣列', () => {
    const box = raw({ tag: 'div', rect: { x: 0, y: 0, width: 200, height: 100 }, style: { 'background-color': 'rgb(255, 0, 0)' } })
    const out = toDrawDocV2(doc(raw({ tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 1000 }, children: [box] })), { styles: true, components: false })
    expect(out.tokens!.typography).toEqual([])
    expect(out.tokens!.textStyles).toEqual([])
  })

  // 三張卡片：圖片 + 標題 + 帶 hover 的按鈕（桌機）；標題不同 → 實例有文字覆寫
  function cardsDoc(): CaptureDoc {
    const card = (x: number, title: string) => raw({
      tag: 'div', classList: ['card'], rect: { x, y: 0, width: 300, height: 160 }, style: { 'background-color': 'rgb(255, 255, 255)' },
      children: [
        raw({ tag: 'h3', rect: { x, y: 0, width: 300, height: 20 }, style: textStyle, text: { characters: title, runs: [] } }),
        raw({
          tag: 'a', classList: ['btn'], hover: { '': { 'background-color': 'rgb(0, 0, 255)' } },
          rect: { x, y: 20, width: 120, height: 40 }, style: { 'background-color': 'rgb(255, 0, 0)' },
          children: [raw({ tag: 'span', rect: { x, y: 20, width: 120, height: 40 }, style: textStyle, text: { characters: 'Go', runs: [] } })],
        }),
      ],
    })
    const body = raw({
      tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 1000 },
      style: { display: 'flex', 'flex-direction': 'row', 'align-items': 'flex-start' },
      children: [card(0, 'A'), card(320, 'B'), card(640, 'C')],
    })
    return doc(body)
  }
  const runsOf = (out: ReturnType<typeof toDrawDocV2>) => {
    const runs: DrawTextRun[] = []
    const visit = (n: DrawNode) => {
      if (n.kind === 'text') runs.push(...n.runs)
      if (n.kind === 'instance') for (const o of Object.values(n.overrides)) runs.push(...(o.runs ?? []))
    }
    for (const p of out.pages) walk(p.root, visit)
    for (const c of out.components ?? []) for (const v of c.variants) walk(v.root, visit)
    return runs
  }

  it('components + styles：主元件和實例覆寫裡的 run 都有 textStyle 與 colorToken', () => {
    const out = toDrawDocV2(cardsDoc(), { styles: true, components: true })
    expect(out.components!.length).toBeGreaterThan(0)
    let instances = 0
    let overrideRuns = 0
    for (const p of out.pages) walk(p.root, (n) => {
      if (n.kind !== 'instance') return
      instances++
      for (const o of Object.values(n.overrides)) overrideRuns += o.runs?.length ?? 0
    })
    expect(instances).toBe(3)
    expect(overrideRuns).toBeGreaterThan(0)
    const runs = runsOf(out)
    expect(runs.length).toBeGreaterThan(overrideRuns)
    for (const r of runs) {
      expect(r.textStyle).toBeTruthy()
      expect(r.colorToken).toBeTruthy()
    }
    const ids = new Set(out.tokens!.textStyles.map(t => t.id))
    expect(runs.every(r => ids.has(r.textStyle!))).toBe(true)
  })

  it('components + styles：Hover variant 的顏色也進顏色變數', () => {
    const out = toDrawDocV2(cardsDoc(), { styles: true, components: true })
    const hover = out.components!.flatMap(c => c.variants).find(v => v.state === 'Hover')!
    expect(hover).toBeTruthy()
    const blue = out.tokens!.colors.find(c => c.value.b > 0.9 && c.value.r < 0.1)
    expect(blue).toBeTruthy()
    let tokened = false
    walk(hover.root, (n) => { for (const f of n.fills ?? []) if (f.type === 'SOLID' && f.colorToken === blue!.id) tokened = true })
    expect(tokened).toBe(true)
  })

  it('components: true、styles: false → 有 components，沒有 tokens', () => {
    const out = toDrawDocV2(cardsDoc(), { styles: false, components: true })
    expect(out.components!.length).toBeGreaterThan(0)
    expect(out.notes).toEqual({ notInstanced: 0 })
    expect('tokens' in out).toBe(false)
    expect(JSON.stringify(out)).not.toMatch(/colorToken|"textStyle"/)
    const inst: DrawInstance[] = []
    for (const p of out.pages) walk(p.root, n => { if (n.kind === 'instance') inst.push(n) })
    expect(inst).toHaveLength(3)
  })

  it('components: false → 沒有 components 與 notes，也沒有 instance', () => {
    const out = toDrawDocV2(cardsDoc(), { styles: true, components: false })
    expect('components' in out).toBe(false)
    expect('notes' in out).toBe(false)
    expect(JSON.stringify(out)).not.toContain('"instance"')
  })
})

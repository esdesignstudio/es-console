import { beforeEach, describe, expect, it } from 'vitest'
import type { DrawFrame, DrawInstance, DrawNode, DrawText, RawNode, ViewportCapture, ViewportKey } from '~~/layers/tools/shared/figma-capture/types'
import { buildComponents, diffOverrides, sameShape } from '~~/layers/tools/server/utils/figmaCapture/components/build'
import { convertSubtree, toDrawFrame } from '~~/layers/tools/server/utils/figmaCapture/toDraw'
import { raw, resetRawId } from './helpers'

beforeEach(() => resetRawId())

const images = { assets: {}, svgs: {} }
const textStyle = { 'font-family': 'Inter', 'font-size': '16px', 'font-weight': '400', 'line-height': '20px', color: 'rgb(0, 0, 0)', 'letter-spacing': 'normal' }

interface CardOpts { bg?: string; height?: number; titleH?: number; img?: string; button?: string; width?: number; abs?: boolean }
/** 卡片：上面圖片、下面標題，可選一顆按鈕；高度沒給就剛好包住內容（HUG）。abs：子節點都絕對定位（卡片沒有 Auto Layout → FIXED）。 */
function card(x: number, y: number, title: string, o: CardOpts = {}): RawNode {
  const w = o.width ?? 300
  const titleH = o.titleH ?? 20
  const pos = o.abs ? { position: 'absolute' } : {}
  const children: RawNode[] = [
    raw({ tag: 'img', style: pos, rect: { x, y, width: w, height: 100 }, image: { imageId: o.img ?? 'img-a', objectFit: 'cover' } }),
    raw({ tag: 'h3', rect: { x, y: y + 100, width: w, height: titleH }, style: { ...textStyle, ...pos }, text: { characters: title, runs: [] } }),
  ]
  let contentH = 100 + titleH
  if (o.button !== undefined) {
    children.push(raw({
      tag: 'a', classList: ['btn'], hover: { '': { 'background-color': 'rgb(0, 0, 255)' } },
      rect: { x, y: y + contentH, width: 120, height: 40 },
      style: { 'background-color': 'rgb(255, 0, 0)' },
      children: [raw({ tag: 'span', rect: { x, y: y + contentH, width: 120, height: 40 }, style: textStyle, text: { characters: o.button, runs: [] } })],
    }))
    contentH += 40
  }
  return raw({
    tag: 'div', classList: ['card'],
    rect: { x, y, width: w, height: o.height ?? contentH },
    style: { 'background-color': o.bg ?? 'rgb(255, 255, 255)', ...(o.abs ? { position: 'relative' } : {}) },
    children,
  })
}

function vp(viewport: ViewportKey, children: RawNode[]): ViewportCapture {
  const width = viewport === 'desktop' ? 1440 : 375
  const root = raw({ tag: 'body', rect: { x: 0, y: 0, width, height: 2000 }, style: { display: 'flex', 'flex-direction': viewport === 'desktop' ? 'row' : 'column', 'align-items': 'flex-start' }, children })
  return { viewport, width, pageHeight: 2000, pageBackground: 'rgb(255, 255, 255)', fonts: [], root, ok: true }
}
const pageOf = (v: ViewportCapture) => ({ viewport: v.viewport, root: toDrawFrame(v, images), raw: v.root })
const row = (...titles: string[]) => titles.map((t, i) => card(i * 320, 0, t, { img: `img-${i}` }))

function collect(n: DrawNode, out: DrawNode[] = []): DrawNode[] {
  out.push(n)
  if (n.kind === 'frame') n.children.forEach(c => collect(c, out))
  return out
}
const instancesOf = (root: DrawFrame) => collect(root).filter((n): n is DrawInstance => n.kind === 'instance')

describe('buildComponents', () => {
  it('三張卡片 → 1 個元件、3 個實例，各自覆寫標題文字與圖片', () => {
    const p = pageOf(vp('desktop', row('A', 'B', 'C')))
    const { components, notInstanced } = buildComponents([p], images)
    expect(components).toHaveLength(1)
    expect(notInstanced).toBe(0)
    const c = components[0]!
    expect(c.id).toBe('k1')
    expect(c.name).toBe('card')
    expect(c.variants).toHaveLength(1)
    expect(c.variants[0]!.viewport).toBe('desktop')
    expect(c.variants[0]!.state).toBe('Default')
    expect(c.variants[0]!.root.x).toBe(0)
    expect(c.variants[0]!.root.y).toBe(0)

    const inst = instancesOf(p.root)
    expect(inst).toHaveLength(3)
    expect(p.root.children.every(ch => ch.kind === 'instance')).toBe(true)
    expect(inst.map(i => i.x)).toEqual([0, 320, 640])
    expect(inst.every(i => i.componentId === 'k1' && i.variant.viewport === 'desktop' && i.variant.state === 'Default')).toBe(true)
    // 第一張就是主元件，不用覆寫
    expect(inst[0]!.overrides).toEqual({})
    expect(inst[1]!.overrides['1']!.characters).toBe('B')
    expect(inst[1]!.overrides['1']!.runs).toBeDefined()
    expect(inst[1]!.overrides['0']).toEqual({ imageId: 'img-1' })
    expect(inst[2]!.overrides['1']!.characters).toBe('C')
    expect(inst[2]!.overrides['0']).toEqual({ imageId: 'img-2' })
  })

  it('其中一張卡片背景色不同 → 那張不換成實例，notInstanced = 1', () => {
    const cards = [card(0, 0, 'A'), card(320, 0, 'B', { bg: 'rgb(255, 0, 0)' }), card(640, 0, 'C')]
    const p = pageOf(vp('desktop', cards))
    const { components, notInstanced } = buildComponents([p], images)
    expect(components).toHaveLength(1)
    expect(notInstanced).toBe(1)
    expect(p.root.children.map(c => c.kind)).toEqual(['instance', 'frame', 'instance'])
  })

  it('標題 text-align: center 或 opacity .5 的卡片 → 不換成實例，記入 notInstanced', () => {
    const cards = [card(0, 0, 'A'), card(320, 0, 'B'), card(640, 0, 'C'), card(960, 0, 'D')]
    cards[1]!.children[1]!.style['text-align'] = 'center'
    cards[2]!.children[1]!.style.opacity = '0.5'
    const p = pageOf(vp('desktop', cards))
    const { components, notInstanced } = buildComponents([p], images)
    expect(components).toHaveLength(1)
    expect(notInstanced).toBe(2)
    expect(p.root.children.map(c => c.kind)).toEqual(['instance', 'frame', 'frame', 'instance'])
  })

  it('只剩一個能換成實例 → 整群撤銷，不建元件', () => {
    const cards = [card(0, 0, 'A'), card(320, 0, 'B', { bg: 'rgb(255, 0, 0)' })]
    const p = pageOf(vp('desktop', cards))
    const before = structuredClone(p.root)
    const { components, notInstanced } = buildComponents([p], images)
    expect(components).toEqual([])
    expect(notInstanced).toBe(1)
    expect(p.root).toEqual(before)
  })

  it('高度隨內容（HUG）的卡片文字長度不同仍是實例；FIXED 高度差 > 2px 的不是', () => {
    const hug = pageOf(vp('desktop', [card(0, 0, 'A'), card(320, 0, 'B long long', { titleH: 40 }), card(640, 0, 'C')]))
    expect((hug.root.children[1] as DrawFrame).sizingV).toBe('HUG')
    const r1 = buildComponents([hug], images)
    expect(r1.notInstanced).toBe(0)
    expect(instancesOf(hug.root)).toHaveLength(3)
    expect(instancesOf(hug.root)[1]!.height).toBe(140)

    resetRawId()
    const fixed = pageOf(vp('desktop', [card(0, 0, 'A', { height: 200, abs: true }), card(320, 0, 'B', { height: 210, abs: true }), card(640, 0, 'C', { height: 201, abs: true })]))
    expect((fixed.root.children[0] as DrawFrame).sizingV).toBe('FIXED')
    const r2 = buildComponents([fixed], images)
    expect(r2.notInstanced).toBe(1)
    expect(fixed.root.children.map(c => c.kind)).toEqual(['instance', 'frame', 'instance'])
  })

  it('巢狀：被包含的元件排前面，主元件裡的按鈕也是 instance，覆寫路徑 "2.0"', () => {
    // 每張卡片圖片、標題相同，只有按鈕文字不同 → 卡片子節點 [img, h3, a.btn]，按鈕在 index 2
    const cards = ['Buy A', 'Buy B', 'Buy C'].map((b, i) => card(i * 320, 0, 'Same', { button: b }))
    const p = pageOf(vp('desktop', cards))
    const { components, notInstanced } = buildComponents([p], images)
    expect(notInstanced).toBe(0)
    expect(components.map(c => c.name)).toEqual(['a.btn', 'card'])   // 被包含的先
    const [btn, cardC] = components
    // 主元件裡的按鈕也換成 instance
    const masterBtn = cardC!.variants[0]!.root.children[2]!
    expect(masterBtn.kind).toBe('instance')
    expect((masterBtn as DrawInstance).componentId).toBe(btn!.id)

    const outer = p.root.children as DrawInstance[]
    expect(outer.map(o => o.componentId)).toEqual([cardC!.id, cardC!.id, cardC!.id])
    expect(outer[0]!.overrides).toEqual({})
    expect(outer[1]!.overrides['2.0']!.characters).toBe('Buy B')
    expect(outer[2]!.overrides['2.0']!.characters).toBe('Buy C')
  })

  it('卡片內有不同文字的按鈕（巢狀）→ 外層覆寫路徑穿進按鈕：overrides["1.0"] 是按鈕文字', () => {
    const btnCard = (x: number, label: string): RawNode => raw({
      tag: 'div', classList: ['card'], rect: { x, y: 0, width: 300, height: 160 },
      style: { 'background-color': 'rgb(255, 255, 255)' },
      children: [
        raw({ tag: 'img', rect: { x, y: 0, width: 300, height: 100 }, image: { imageId: 'same', objectFit: 'cover' } }),
        raw({
          tag: 'a', classList: ['btn'], hover: { '': { color: 'red' } }, rect: { x, y: 100, width: 120, height: 40 },
          style: { 'background-color': 'rgb(255, 0, 0)' },
          children: [raw({ tag: 'span', rect: { x, y: 100, width: 120, height: 40 }, style: textStyle, text: { characters: label, runs: [] } })],
        }),
        raw({ tag: 'p', rect: { x, y: 140, width: 300, height: 20 }, style: textStyle, text: { characters: 'note', runs: [] } }),
      ],
    })
    const p = pageOf(vp('desktop', [btnCard(0, 'Go'), btnCard(320, 'Stop'), btnCard(640, 'Go')]))
    buildComponents([p], images)
    const outer = p.root.children as DrawInstance[]
    expect(outer.every(o => o.kind === 'instance')).toBe(true)
    expect(outer[1]!.overrides['1.0']!.characters).toBe('Stop')
    expect(outer[2]!.overrides).toEqual({})
  })

  it('主元件的按鈕有覆寫、實例的按鈕跟按鈕主元件一樣 → 實例要把文字蓋回來', () => {
    // 第一顆按鈕（按鈕主元件）在卡片外面，第一張卡片的按鈕文字不同
    const lone = raw({
      tag: 'a', classList: ['btn'], hover: { '': { color: 'red' } }, rect: { x: 0, y: 1000, width: 120, height: 40 },
      style: { 'background-color': 'rgb(255, 0, 0)' },
      children: [raw({ tag: 'span', rect: { x: 0, y: 1000, width: 120, height: 40 }, style: textStyle, text: { characters: 'Default', runs: [] } })],
    })
    const cards = [card(0, 0, 'Same', { button: 'Other' }), card(320, 0, 'Same', { button: 'Default' })]
    const p = pageOf(vp('desktop', [lone, ...cards]))
    const { components } = buildComponents([p], images)
    expect(components.map(c => c.name)).toEqual(['a.btn', 'card'])
    const [, c1, c2] = p.root.children as DrawInstance[]
    expect(c1!.kind).toBe('instance')
    expect(c1!.overrides).toEqual({})
    expect(c2!.overrides['2.0']!.characters).toBe('Default')
  })

  it('桌機與手機各三張同 class 卡片、文字相同 → 一個元件兩個 variant', () => {
    const desk = pageOf(vp('desktop', row('A', 'B', 'C')))
    const mobCards = ['A', 'B', 'C'].map((t, i) => card(20, i * 140, t, { width: 335, img: `img-${i}` }))
    const mob = pageOf(vp('mobile', mobCards))
    const { components } = buildComponents([desk, mob], images)
    expect(components).toHaveLength(1)
    expect(components[0]!.variants.map(v => v.viewport)).toEqual(['desktop', 'mobile'])
    expect(components[0]!.variants[1]!.root.width).toBe(335)
    expect(instancesOf(desk.root).every(i => i.variant.viewport === 'desktop' && i.componentId === 'k1')).toBe(true)
    expect(instancesOf(mob.root).every(i => i.variant.viewport === 'mobile' && i.componentId === 'k1')).toBe(true)
  })

  it('桌機與手機文字不重疊 → 不配對，兩個元件各一個 variant', () => {
    const desk = pageOf(vp('desktop', row('A', 'B', 'C')))
    const mob = pageOf(vp('mobile', ['X', 'Y', 'Z'].map((t, i) => card(20, i * 140, t, { width: 335, img: `img-${i}` }))))
    const { components } = buildComponents([desk, mob], images)
    expect(components).toHaveLength(2)
    expect(components.map(c => c.variants.map(v => v.viewport)).sort()).toEqual([['desktop'], ['mobile']])
    expect(new Set(components.map(c => c.name)).size).toBe(2)
  })

  it('只有手機頁 → variants 只有 Mobile', () => {
    const mob = pageOf(vp('mobile', ['A', 'B', 'C'].map((t, i) => card(20, i * 140, t, { width: 335 }))))
    const { components } = buildComponents([mob], images)
    expect(components).toHaveLength(1)
    expect(components[0]!.variants.map(v => v.viewport)).toEqual(['mobile'])
  })

  it('沒有重複結構 → components 為空陣列，頁面樹不變', () => {
    const p = pageOf(vp('desktop', [card(0, 0, 'A')]))
    const before = structuredClone(p.root)
    const out = buildComponents([p], images)
    expect(out).toEqual({ components: [], notInstanced: 0 })
    expect(p.root).toEqual(before)
  })

  it('maxSets 限制元件組數', () => {
    const other = (x: number, t: string) => raw({
      tag: 'section', classList: ['tile'], rect: { x, y: 500, width: 100, height: 120 },
      style: { 'background-color': 'rgb(0, 0, 0)' },
      children: [
        raw({ tag: 'img', rect: { x, y: 500, width: 100, height: 100 }, image: { imageId: 'z', objectFit: 'cover' } }),
        raw({ tag: 'p', rect: { x, y: 600, width: 100, height: 20 }, style: textStyle, text: { characters: t, runs: [] } }),
      ],
    })
    const p = pageOf(vp('desktop', [...row('A', 'B'), other(0, 'x'), other(120, 'y')]))
    const { components } = buildComponents([p], images, { maxSets: 1 })
    expect(components.map(c => c.name)).toEqual(['card'])   // 分數高（面積大）的留下
  })
})

describe('sameShape / diffOverrides', () => {
  it('文字與圖片不比；寬度差 > 2px 不同', () => {
    const v = vp('desktop', [card(0, 0, 'A'), card(320, 0, 'B', { img: 'other' }), card(640, 0, 'C', { width: 303 })])
    const f = toDrawFrame(v, images)
    const [a, b, c] = f.children
    expect(sameShape(a!, b!)).toBe(true)
    expect(sameShape(a!, c!)).toBe(false)
    expect(diffOverrides(a as DrawFrame, c as DrawFrame)).toBeNull()
    expect(diffOverrides(a as DrawFrame, a as DrawFrame)).toEqual({})
  })
})

describe('sameShape：實例不能覆寫的屬性都要相同', () => {
  const base = () => toDrawFrame(vp('desktop', [card(0, 0, 'A')]), images).children[0] as DrawFrame
  const differs = (edit: (f: DrawFrame) => void) => {
    const a = base()
    const b = structuredClone(a)
    edit(b)
    return sameShape(a, b)
  }
  it('layout 的 counterAlign / primaryAlign / wrap / counterGap 不同 → 不同', () => {
    expect(differs(() => {})).toBe(true)
    expect(differs(f => { f.layout!.counterAlign = 'CENTER' })).toBe(false)
    expect(differs(f => { f.layout!.primaryAlign = 'SPACE_BETWEEN' })).toBe(false)
    expect(differs(f => { f.layout!.wrap = true })).toBe(false)
    expect(differs(f => { f.layout!.counterGap = 8 })).toBe(false)
  })
  it('clip、子節點 opacity / sizing / absolute、文字 align 不同 → 不同', () => {
    expect(differs(f => { f.clip = !f.clip })).toBe(false)
    expect(differs(f => { f.children[0]!.opacity = 0.5 })).toBe(false)
    expect(differs(f => { f.children[1]!.sizingH = 'FILL' })).toBe(false)
    expect(differs(f => { f.children[1]!.sizingV = 'FIXED' })).toBe(false)
    expect(differs(f => { f.children[0]!.absolute = true })).toBe(false)
    expect(differs(f => { (f.children[1] as DrawText).align = 'CENTER' })).toBe(false)
  })
  it('最外層的 opacity / sizing 不比（實例自己帶）', () => {
    expect(differs(f => { f.opacity = 0.5; f.sizingH = 'FILL' })).toBe(true)
  })
})

describe('convertSubtree', () => {
  it('座標相對自己，sizing 用 FIXED', () => {
    const c = card(320, 50, 'A')
    const f = convertSubtree(c, images)
    expect(f.kind).toBe('frame')
    expect([f.x, f.y, f.width, f.height]).toEqual([0, 0, 300, 120])
    expect([f.sizingH, f.sizingV]).toEqual(['FIXED', 'FIXED'])
    expect(f.rawId).toBe(c.id)
    expect(f.children.map(ch => [ch.kind, ch.y])).toEqual([['image', 0], ['text', 100]])
  })
})

describe('buildComponents：Hover variant', () => {
  const RED = { r: 1, g: 0, b: 0, a: 1 }
  const BLUE = { r: 0, g: 0, b: 1, a: 1 }
  /** 按鈕：a（紅底）> span（黑字）；hover 時 a 變藍底、span 變白字。path 依 x 區分。 */
  function button(x: number, label: string, o: { transitions?: string[]; noHover?: boolean; y?: number } = {}): RawNode {
    const y = o.y ?? 0
    const path = `a${x}_${y}`
    return raw({
      tag: 'a', classList: ['btn'], path, rect: { x, y, width: 120, height: 40 },
      style: { 'background-color': 'rgb(255, 0, 0)' },
      ...(o.noHover ? {} : { hover: { [path]: { 'background-color': 'rgb(0, 0, 255)' }, [`${path}>span`]: { color: 'rgb(255, 255, 255)' } } }),
      ...(o.transitions ? { motion: { animations: [], attrs: {}, transitions: o.transitions.map(d => ({ property: 'all', duration: d, delay: '0s', easing: 'ease' })) } } : {}),
      children: [raw({ tag: 'span', path: `${path}>span`, rect: { x, y, width: 120, height: 40 }, style: textStyle, text: { characters: label, runs: [] } })],
    })
  }
  const buttons = (vpKey: ViewportKey, o: Parameters<typeof button>[2] = {}) =>
    pageOf(vp(vpKey, ['A', 'B', 'C'].map((t, i) => button(i * 140, t, { ...o, y: vpKey === 'mobile' ? i * 50 : 0 }))))

  /** 結構簽章：kind、rawId、子節點數、instance 的 componentId（不含顏色） */
  const shape = (n: DrawNode): unknown => n.kind === 'frame'
    ? [n.kind, n.rawId, n.children.length, n.layout, n.children.map(shape)]
    : [n.kind, n.rawId, n.kind === 'instance' ? n.componentId : null, n.x, n.y, n.width, n.height]

  it('有 hover 的按鈕元件 → Default + Hover 兩個 variant，Hover 的 fill 是 hover 背景色', () => {
    const p = buttons('desktop')
    const { components } = buildComponents([p], images)
    expect(components).toHaveLength(1)
    const [def, hov] = components[0]!.variants
    expect(components[0]!.variants.map(v => [v.viewport, v.state])).toEqual([['desktop', 'Default'], ['desktop', 'Hover']])
    expect(def!.root.fills).toEqual([{ type: 'SOLID', color: RED }])
    expect(hov!.root.fills).toEqual([{ type: 'SOLID', color: BLUE }])
    // 文字顏色也跟著 hover
    expect((def!.root.children[0] as DrawText).runs[0]!.color).toEqual({ r: 0, g: 0, b: 0, a: 1 })
    expect((hov!.root.children[0] as DrawText).runs[0]!.color).toEqual({ r: 1, g: 1, b: 1, a: 1 })
    // 結構與 Default 完全一樣
    expect(shape(hov!.root)).toEqual(shape(def!.root))
    // 頁面上的實例仍指向 Default
    expect(instancesOf(p.root).every(i => i.variant.state === 'Default')).toBe(true)
  })

  it('transition 0.3s → transitionMs 300；200ms → 200；逗號清單取最長；2s → 1000；沒有 → undefined', () => {
    const ms = (transitions?: string[]) => {
      resetRawId()
      const { components } = buildComponents([buttons('desktop', { transitions })], images)
      return components[0]!.variants.find(v => v.state === 'Hover')!.transitionMs
    }
    expect(ms(['0.3s'])).toBe(300)
    expect(ms(['200ms'])).toBe(200)
    expect(ms(['0.1s, 0.25s', '150ms'])).toBe(250)
    expect(ms(['2s'])).toBe(1000)
    expect(ms(['0s'])).toBeUndefined()
    expect(ms()).toBeUndefined()
    resetRawId()
    const { components } = buildComponents([buttons('desktop', { transitions: ['0.3s'] })], images)
    expect('transitionMs' in components[0]!.variants[0]!).toBe(false)   // Default 不帶
  })

  it('手機的同一元件沒有 Hover variant', () => {
    const desk = buttons('desktop')
    const mob = buttons('mobile')
    const { components } = buildComponents([desk, mob], images)
    expect(components).toHaveLength(1)
    expect(components[0]!.variants.map(v => [v.viewport, v.state])).toEqual([['desktop', 'Default'], ['desktop', 'Hover'], ['mobile', 'Default']])
  })

  it('沒有 hover（或 hover 只改到被壓掉的節點）→ 只有 Default', () => {
    const { components } = buildComponents([buttons('desktop', { noHover: true })], images)
    expect(components[0]!.variants.map(v => v.state)).toEqual(['Default'])
  })

  it('卡片自己 hover 陰影變深、內含有 hover 的按鈕 → 卡片 Hover 裡的按鈕仍是 Default 實例，按鈕的 Hover 在按鈕元件', () => {
    const hoverCard = (x: number): RawNode => {
      const btn = button(x, 'Go', { y: 100 })
      const path = `card${x}`
      return raw({
        tag: 'div', classList: ['card'], path, rect: { x, y: 0, width: 300, height: 140 },
        style: { 'background-color': 'rgb(255, 255, 255)' },
        // 卡片 hover：自己加陰影；`.card:hover .btn` 也讓按鈕變色（按鈕是巢狀實例，卡片 Hover 不套用）
        hover: { [path]: { 'box-shadow': 'rgba(0, 0, 0, 0.5) 0px 4px 12px 0px' }, [btn.path]: { 'background-color': 'rgb(0, 255, 0)' } },
        children: [
          raw({ tag: 'img', path: `${path}>img`, rect: { x, y: 0, width: 300, height: 100 }, image: { imageId: 'same', objectFit: 'cover' } }),
          btn,
        ],
      })
    }
    const p = pageOf(vp('desktop', [hoverCard(0), hoverCard(320), hoverCard(640)]))
    const { components } = buildComponents([p], images)
    expect(components.map(c => c.name)).toEqual(['a.btn', 'card'])
    const [btnC, cardC] = components
    expect(btnC!.variants.map(v => v.state)).toEqual(['Default', 'Hover'])
    expect(btnC!.variants[1]!.root.fills).toEqual([{ type: 'SOLID', color: BLUE }])

    expect(cardC!.variants.map(v => v.state)).toEqual(['Default', 'Hover'])
    const [def, hov] = cardC!.variants
    expect(def!.root.effects).toEqual([])
    expect(hov!.root.effects).toHaveLength(1)
    expect(hov!.root.effects[0]!.blur).toBe(12)
    // 結構一樣：按鈕在兩個 variant 都是同一個元件的 Default 實例
    expect(shape(hov!.root)).toEqual(shape(def!.root))
    const nested = hov!.root.children[1] as DrawInstance
    expect(nested.kind).toBe('instance')
    expect(nested.componentId).toBe(btnC!.id)
    expect(nested.variant.state).toBe('Default')
    expect(nested).toEqual(def!.root.children[1])
  })
})

import { describe, expect, it, beforeEach } from 'vitest'
import type { CaptureDoc, DrawFrame, DrawNode, RawNode, ViewportCapture } from '~~/layers/tools/shared/figma-capture/types'
import { expandFontFamilies, toDrawDoc } from '~~/layers/tools/server/utils/figmaCapture/toDraw'
import { raw, resetRawId } from './helpers'

const textStyle = { 'font-family': '"Noto Sans TC", sans-serif', 'font-size': '32px', 'font-weight': '700', 'line-height': '40px', color: 'rgb(0, 0, 0)', 'letter-spacing': 'normal' }

function vp(root: RawNode, over: Partial<ViewportCapture> = {}): ViewportCapture {
  return { viewport: 'desktop', width: 1440, pageHeight: 1000, pageBackground: 'rgb(255, 255, 255)', fonts: [], root, ok: true, ...over }
}
function doc(v: ViewportCapture, extra: Partial<CaptureDoc> = {}): CaptureDoc {
  return { schemaVersion: 1, url: 'https://x.test', capturedAt: 'now', viewports: { desktop: v }, images: {}, ...extra }
}
const find = (n: DrawNode, pred: (n: DrawNode) => boolean): DrawNode | undefined => {
  if (pred(n)) return n
  if (n.kind === 'frame') for (const c of n.children) { const f = find(c, pred); if (f) return f }
}

beforeEach(resetRawId)

describe('toDrawDoc', () => {
  it('converts header / section / absolute decoration', () => {
    const header = raw({
      tag: 'header', rect: { x: 0, y: 0, width: 1440, height: 100 },
      style: { display: 'flex', 'flex-direction': 'row', 'background-color': 'rgb(0, 0, 255)' },
      children: [
        raw({ tag: 'div', rect: { x: 0, y: 0, width: 100, height: 100 }, style: { 'background-color': 'rgb(255, 0, 0)' } }),
        raw({ tag: 'div', rect: { x: 200, y: 0, width: 100, height: 100 }, style: { 'background-color': 'rgb(0, 255, 0)' } }),
      ],
    })
    const h2 = raw({ tag: 'h2', rect: { x: 0, y: 100, width: 600, height: 40 }, style: textStyle, text: { characters: 'Hello', runs: [{ start: 0, end: 5, style: {} }] } })
    const img = raw({ tag: 'img', rect: { x: 0, y: 140, width: 300, height: 200 }, image: { imageId: 'i1', objectFit: 'contain' } })
    const deco = raw({ tag: 'div', classList: ['deco'], rect: { x: 1000, y: 150, width: 50, height: 50 }, style: { position: 'absolute', 'background-color': 'rgb(1, 2, 3)' } })
    const section = raw({ tag: 'section', rect: { x: 0, y: 100, width: 1440, height: 300 }, style: { 'background-color': 'rgb(240, 240, 240)' }, children: [h2, img, deco] })
    const body = raw({ tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 1000 }, children: [header, section] })

    const out = toDrawDoc(doc(vp(body)))
    const root = out.pages[0]!.root
    expect(root.name).toBe('Desktop 1440')
    expect(root.height).toBe(1000)
    expect(root.fills).toEqual([{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }])

    const hd = find(root, n => n.name === 'header') as DrawFrame
    expect(hd.layout?.mode).toBe('HORIZONTAL')
    const d = find(root, n => n.name === 'deco')!
    expect(d.absolute).toBe(true)
    expect(d.x).toBe(1000)
    expect(d.y).toBe(50)
    expect(find(root, n => n.kind === 'image')).toMatchObject({ kind: 'image', scaleMode: 'FIT' })
    const t = find(root, n => n.kind === 'text')!
    expect(t).toMatchObject({ kind: 'text', sizingH: 'FIXED' })
    expect((t as any).runs[0].fontSize).toBe(32)
    expect(out.fontsWanted).toEqual([{ families: ['Noto Sans TC', 'sans-serif'], weight: 700, italic: false }])
  })

  it('stacks backgrounds: color bottom, image layers reversed', () => {
    const el = raw({
      rect: { x: 0, y: 0, width: 200, height: 100 },
      style: { 'background-color': 'rgb(255, 255, 255)', 'background-image': 'url("a.jpg"), linear-gradient(red, blue)', 'background-size': 'cover, auto', 'background-repeat': 'no-repeat, repeat' },
      backgroundImageIds: ['a1'],
    })
    const body = raw({ tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 1000 }, children: [el] })
    const root = toDrawDoc(doc(vp(body), { images: { a1: { imageId: 'a1', url: 'a.jpg', contentType: 'image/jpeg', bytes: 1, ok: true } } })).pages[0]!.root
    const f = root.children[0] as DrawFrame
    expect(f.fills.map(x => x.type)).toEqual(['SOLID', 'GRADIENT_LINEAR', 'IMAGE'])
    expect(f.fills[2]).toMatchObject({ scaleMode: 'FILL' })
  })

  it('skips background images with ok:false', () => {
    const el = raw({ rect: { x: 0, y: 0, width: 200, height: 100 }, style: { 'background-image': 'url("a.jpg")' }, backgroundImageIds: ['a1'] })
    const body = raw({ tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 1000 }, children: [el] })
    const root = toDrawDoc(doc(vp(body), { images: { a1: { imageId: 'a1', url: 'a.jpg', contentType: '', bytes: 0, ok: false } } })).pages[0]!.root
    expect((root.children[0] as DrawFrame).fills).toEqual([])
  })

  it('inserts spacer frames, reverse order and strokes/radii', () => {
    const mk = (y: number, id: string) => raw({ classList: [id], rect: { x: 0, y, width: 100, height: 50 }, style: { 'background-color': 'rgb(9, 9, 9)', 'border-top-width': '2px', 'border-top-color': 'rgb(1, 1, 1)', 'border-top-left-radius': '50%' } })
    const col = raw({ rect: { x: 0, y: 0, width: 100, height: 400 }, style: { display: 'flex', 'flex-direction': 'column' }, children: [mk(0, 'a'), mk(100, 'b'), mk(350, 'c')] })
    const body = raw({ tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 1000 }, children: [col] })
    const f = toDrawDoc(doc(vp(body))).pages[0]!.root.children[0] as DrawFrame
    expect(f.children.map(c => c.name)).toEqual(['a', 'b', 'spacer', 'c'])
    expect(f.children[2]).toMatchObject({ rawId: -1, sizingH: 'FIXED', sizingV: 'FIXED', height: 100, width: 0.01, fills: [] })
    const a = f.children[0] as DrawFrame
    expect(a.strokeWeights).toEqual([2, 0, 0, 0])
    expect(a.radii[0]).toBe(25)
  })

  it.each([
    ['body margin', { x: 8, y: 8, width: 1424, height: 900 }],
    ['centered body', { x: 120, y: 0, width: 1200, height: 900 }],
  ])('keeps page coordinates with %s', (_n, rect) => {
    const a = raw({ rect: { x: 150, y: 40, width: 100, height: 50 }, style: { 'background-color': 'rgb(9, 9, 9)' } })
    const b = raw({ rect: { x: 300, y: 500, width: 100, height: 50 }, style: { 'background-color': 'rgb(9, 9, 9)', position: 'absolute' } })
    const body = raw({ tag: 'body', rect, style: { 'background-color': 'rgb(5, 5, 5)', 'box-shadow': '0 0 4px red' }, children: [a, b] })
    const root = toDrawDoc(doc(vp(body))).pages[0]!.root
    expect(root.effects).toEqual([])
    const kids = root.children.filter(c => c.name !== 'spacer')
    expect(kids.map(c => [c.x, c.y])).toEqual([[150, 40], [300, 500]])
  })

  it('omits failed viewports', () => {
    const body = raw({ tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 1000 } })
    const d: CaptureDoc = { ...doc(vp(body)), viewports: { desktop: vp(body), mobile: vp(body, { viewport: 'mobile', width: 390, ok: false, error: 'x' }) } }
    expect(toDrawDoc(d).pages).toHaveLength(1)
  })

  it('handles 3000 nodes quickly', () => {
    const kids: RawNode[] = []
    for (let i = 0; i < 3000; i++) kids.push(raw({ tag: 'p', rect: { x: 0, y: i * 20, width: 400, height: 20 }, style: textStyle, text: { characters: 'x', runs: [] } }))
    const body = raw({ tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 60000 }, children: kids })
    const t = performance.now()
    toDrawDoc(doc(vp(body, { pageHeight: 60000 })))
    expect(performance.now() - t).toBeLessThan(2000)
  })
})

describe('繪製順序（z-index 與 fixed）', () => {
  const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
  const childNames = (n: DrawNode) => (n.kind === 'frame' ? n.children.map(c => c.name) : [])

  it('包在 0×0 wrapper 裡的 fixed header 提到最外層、畫在頁面內容之上', () => {
    const header = raw({ tag: 'header', classList: ['site-header'], rect: box(0, 0, 1440, 78), style: { position: 'fixed', 'z-index': '100', 'background-color': 'rgb(10, 10, 10)' } })
    const wrapper = raw({ tag: 'div', rect: box(0, 0, 0, 0), children: [header] })
    const hero = raw({ tag: 'section', classList: ['hero'], rect: box(0, 0, 1440, 900), style: { 'background-color': 'rgb(200, 0, 0)' } })
    const footer = raw({ tag: 'footer', rect: box(0, 900, 1440, 100), style: { 'background-color': 'rgb(0, 0, 200)' } })
    const main = raw({ tag: 'main', rect: box(0, 0, 1440, 900), children: [wrapper, hero] })
    const body = raw({ tag: 'body', rect: box(0, 0, 1440, 1000), children: [main, footer] })
    const root = toDrawDoc(doc(vp(body, { pageHeight: 1000 }))).pages[0]!.root
    // header 是最外層的最後一個（畫在最上面）；main 只剩 hero（空掉的 0×0 wrapper 不留，main 被壓平成 hero）
    expect(childNames(root)).toEqual(['section.hero', 'footer', 'header.site-header'])
  })

  it('z-index 0 的 fixed 背景（例如 WebGL 主視覺）留在原處，不蓋到後面的內容上', () => {
    const bg = raw({ tag: 'div', classList: ['three-home'], rect: box(0, 0, 1440, 900), style: { position: 'fixed', 'z-index': '0', 'background-color': 'rgb(20, 0, 0)' } })
    // wrapper 與背景尺寸不同，不會被壓平成同一層
    const bgWrap = raw({ tag: 'div', classList: ['bg-wrap'], rect: box(0, 0, 1440, 950), children: [bg] })
    const page = raw({ tag: 'div', classList: ['page'], rect: box(0, 0, 1440, 1000), style: { 'background-color': 'rgba(0, 0, 0, 0)' }, children: [
      raw({ tag: 'section', classList: ['hero'], rect: box(0, 0, 1440, 900), style: { position: 'relative', 'z-index': '1', 'background-color': 'rgb(0, 0, 50)' } }),
      raw({ tag: 'section', classList: ['next'], rect: box(0, 900, 1440, 100), style: { 'background-color': 'rgb(0, 50, 0)' } }),
    ] })
    const body = raw({ tag: 'body', rect: box(0, 0, 1440, 1000), children: [bgWrap, page] })
    const root = toDrawDoc(doc(vp(body, { pageHeight: 1000 }))).pages[0]!.root
    const names = childNames(root)
    expect(names).not.toContain('three-home')
    expect(find(root, n => n.name === 'three-home')).toBeTruthy()
  })

  it('z-index 相同時照 DOM 順序：排在前面的 absolute 背景圖，放到後面 relative 內容的下面', () => {
    // 頁尾：先放 absolute 的裝飾圖，再放 relative 的內容（兩個都是 z auto）→ 瀏覽器裡內容畫在圖上面
    const deco = raw({ tag: 'img', classList: ['deco'], rect: box(150, 480, 360, 360), style: { position: 'absolute' }, image: { imageId: 'bbbbbbbbbbbbbbbb', objectFit: 'fill' } })
    const content = raw({ tag: 'div', classList: ['content'], rect: box(0, 0, 360, 700), style: { position: 'relative' }, children: [
      raw({ tag: 'p', rect: box(24, 48, 312, 64), text: { characters: '頁尾', runs: [] } as any }),
    ] })
    const wrap = raw({ tag: 'div', classList: ['wrap'], rect: box(0, 0, 360, 700), style: { position: 'relative', overflow: 'hidden', 'background-color': 'rgb(30, 80, 60)' }, children: [deco, content] })
    const body = raw({ tag: 'body', rect: box(0, 0, 360, 800), children: [wrap] })
    const w = find(toDrawDoc(doc(vp(body, { width: 360, pageHeight: 800 }))).pages[0]!.root, n => n.name === 'wrap')!
    expect(childNames(w)).toEqual(['img.deco', 'content'])

    // 反過來（內容在前、absolute 在後）→ absolute 照舊蓋在上面
    wrap.children = [content, deco]
    const w2 = find(toDrawDoc(doc(vp(body, { width: 360, pageHeight: 800 }))).pages[0]!.root, n => n.name === 'wrap')!
    expect(childNames(w2)).toEqual(['content', 'img.deco'])
  })

  it('祖先有 transform 時 fixed 相對該祖先，不提出來', () => {
    const fixed = raw({ tag: 'div', classList: ['badge'], rect: box(10, 10, 50, 20), style: { position: 'fixed', 'background-color': 'rgb(0, 0, 255)' } })
    const card = raw({ tag: 'div', classList: ['card'], rect: box(0, 0, 300, 200), style: { transform: 'matrix(1, 0, 0, 1, 0, 0)', 'background-color': 'rgb(255, 255, 255)' }, children: [fixed] })
    const other = raw({ tag: 'div', classList: ['other'], rect: box(0, 200, 300, 100), style: { 'background-color': 'rgb(0, 200, 0)' } })
    const body = raw({ tag: 'body', rect: box(0, 0, 1440, 900), children: [card, other] })
    const root = toDrawDoc(doc(vp(body, { pageHeight: 900 }))).pages[0]!.root
    expect(childNames(find(root, n => n.name === 'card')!)).toContain('badge')
    expect(childNames(root)).not.toContain('badge')
  })

  it('同層依 CSS 繪製順序：負 z 在最下、一般內容維持順序、其餘定位元素依 z 由小到大', () => {
    const a = raw({ tag: 'div', classList: ['za5'], rect: box(0, 0, 100, 100), style: { position: 'absolute', 'z-index': '5', 'background-color': 'rgb(1, 1, 1)' } })
    const b = raw({ tag: 'div', classList: ['zneg'], rect: box(0, 0, 100, 100), style: { position: 'absolute', 'z-index': '-1', 'background-color': 'rgb(2, 2, 2)' } })
    const c1 = raw({ tag: 'div', classList: ['flow-one'], rect: box(0, 0, 1440, 100), style: { 'background-color': 'rgb(3, 3, 3)' } })
    const d = raw({ tag: 'div', classList: ['za2'], rect: box(0, 0, 100, 100), style: { position: 'absolute', 'z-index': '2', 'background-color': 'rgb(4, 4, 4)' } })
    const c2 = raw({ tag: 'div', classList: ['flow-two'], rect: box(0, 100, 1440, 100), style: { 'background-color': 'rgb(5, 5, 5)' } })
    const e = raw({ tag: 'div', classList: ['zauto'], rect: box(0, 0, 100, 100), style: { position: 'absolute', 'background-color': 'rgb(6, 6, 6)' } })
    const sec = raw({ tag: 'section', rect: box(0, 0, 1440, 200), style: { position: 'relative', 'background-color': 'rgb(9, 9, 9)' }, children: [a, b, c1, d, c2, e] })
    const after = raw({ tag: 'div', classList: ['after'], rect: box(0, 200, 1440, 100), style: { 'background-color': 'rgb(7, 7, 7)' } })
    const body = raw({ tag: 'body', rect: box(0, 0, 1440, 300), children: [sec, after] })
    const root = toDrawDoc(doc(vp(body, { pageHeight: 300 }))).pages[0]!.root
    expect(childNames(find(root, n => n.name === 'section')!)).toEqual(['zneg', 'flow-one', 'flow-two', 'zauto', 'za2', 'za5'])
  })
})

describe('主視覺：光暈、漸層字、SVG 圖片', () => {
  const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
  const childNames = (n: DrawNode) => (n.kind === 'frame' ? n.children.map(c => c.name) : [])

  it('z-index 比「在排版流裡、有定位的兄弟」低的絕對定位元素放到最下層', () => {
    const glow = raw({ tag: 'div', classList: ['glow'], rect: box(58, 0, 300, 395), style: { position: 'absolute', 'z-index': '1', 'background-color': 'rgb(1, 1, 1)' } })
    const header = raw({ tag: 'header', classList: ['hd'], rect: box(0, 0, 360, 64), style: { position: 'absolute', 'z-index': '5', 'background-color': 'rgb(2, 2, 2)' } })
    const hero = raw({ tag: 'section', classList: ['hero'], rect: box(0, 0, 360, 400), style: { position: 'relative', 'z-index': '2', 'background-color': 'rgb(3, 3, 3)' } })
    const next = raw({ tag: 'section', classList: ['next'], rect: box(0, 400, 360, 400), style: { 'background-color': 'rgb(4, 4, 4)' } })
    const top = raw({ tag: 'div', classList: ['top'], rect: box(0, 0, 360, 800), style: { position: 'relative', 'background-color': 'rgb(255, 255, 255)' }, children: [glow, header, hero, next] })
    const footer = raw({ tag: 'footer', rect: box(0, 800, 360, 100), style: { 'background-color': 'rgb(5, 5, 5)' } })
    const body = raw({ tag: 'body', rect: box(0, 0, 360, 900), children: [top, footer] })
    const root = toDrawDoc(doc(vp(body, { width: 360, pageHeight: 900 }))).pages[0]!.root
    expect(childNames((root as DrawFrame).children[0]!)).toEqual(['glow', 'section.hero', 'section.next', 'header.hd'])
  })

  it('background-clip: text 的 run 帶漸層 paint，color 退回第一個顏色', () => {
    const h1 = raw({
      tag: 'h1', rect: box(0, 0, 360, 100), style: textStyle,
      text: { characters: '自然的事\n需要', runs: [
        { start: 0, end: 5, style: { color: 'rgba(0, 0, 0, 0)', 'background-clip': 'text', 'background-image': 'linear-gradient(90deg, rgb(64, 155, 84), rgb(0, 168, 180))', 'clip-box': '0 0 144 50' } },
        { start: 5, end: 7, style: {} },
      ] },
    })
    const body = raw({ tag: 'body', rect: box(0, 0, 360, 300), children: [h1] })
    const t = find(toDrawDoc(doc(vp(body, { width: 360 }))).pages[0]!.root, n => n.kind === 'text') as any
    expect(t.runs[0].paint).toMatchObject({ type: 'GRADIENT_LINEAR', angleDeg: 90 })
    expect(t.runs[0].color).toEqual({ r: 64 / 255, g: 155 / 255, b: 84 / 255, a: 1 })
    expect(t.runs[0].paintBox).toEqual([0, 0, 144, 50])
    expect(t.runs[1].paint).toBeUndefined()
  })

  it('SVG 圖片（<img src=*.svg>）改成 svg 節點，尺寸設成版面上的大小', () => {
    const img = raw({ tag: 'img', classList: ['logo'], rect: box(16, 12, 177, 40), image: { imageId: 'aaaaaaaaaaaaaaaa', objectFit: 'fill' } })
    const body = raw({ tag: 'body', rect: box(0, 0, 360, 300), children: [img] })
    const d = doc(vp(body, { width: 360 }), { images: { aaaaaaaaaaaaaaaa: { imageId: 'aaaaaaaaaaaaaaaa', url: 'data:…', contentType: 'image/svg+xml', bytes: 10, ok: true } } })
    const out = toDrawDoc(d, { svgImages: { aaaaaaaaaaaaaaaa: '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="354" height="80"><rect width="10" height="10"/></svg>' } })
    const n = find(out.pages[0]!.root, n => n.name === 'img.logo') as any
    expect(n.kind).toBe('svg')
    expect(n.svg).toMatch(/^<svg[^>]* width="177" height="40"/)
    expect(n.svg).toContain('viewBox="0 0 354 80"')
    expect(n.svg).toContain('preserveAspectRatio="none"')
    // 沒有內容的 SVG 照舊當圖片
    expect((find(toDrawDoc(d).pages[0]!.root, n => n.name === 'img.logo') as any).kind).toBe('image')
  })

  it('擷取時寫進 n.svg 的 cairo SVG（mask + 去色 filter）也會攤平', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="60" height="60"><defs>'
      + '<filter id="f"><feColorMatrix values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0"/></filter>'
      + '<g id="m-src"><rect width="60" height="60" fill="rgb(0%, 0%, 0%)"/></g><mask id="m"><g filter="url(#f)"><use xlink:href="#m-src"/></g></mask>'
      + '<g id="logo"><path fill="rgb(20%, 63%, 17%)" d="M 10 10 L 50 10 L 50 50 Z"/></g></defs>'
      + '<g mask="url(#m)"><use xlink:href="#logo"/></g></svg>'
    const img = raw({ tag: 'img', classList: ['logo'], rect: box(16, 12, 177, 40), svg })
    const body = raw({ tag: 'body', rect: box(0, 0, 360, 300), children: [img] })
    const n = find(toDrawDoc(doc(vp(body, { width: 360 }))).pages[0]!.root, n => n.name === 'img.logo') as any
    expect(n.kind).toBe('svg')
    const outside = n.svg.replace(/<defs>[\s\S]*?<\/defs>/g, '')
    expect(outside).not.toMatch(/<use|mask=|filter=/)
    expect(outside).toContain('d="M 10 10 L 50 10 L 50 50 Z"')
  })
})

describe('inset 圓圈（box-shadow: inset 0 0 0 Npx）', () => {
  const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })
  const ring = (shadow: string, extra: Record<string, string> = {}) => {
    const dot = raw({ tag: 'span', classList: ['dot'], rect: box(10, 10, 44, 44), style: { 'background-color': 'rgb(255, 255, 255)', 'box-shadow': shadow, ...extra } })
    const body = raw({ tag: 'body', rect: box(0, 0, 360, 300), children: [dot] })
    return find(toDrawDoc(doc(vp(body, { width: 360 }))).pages[0]!.root, n => n.name === 'dot') as DrawFrame
  }

  it('沒有位移、沒有模糊的 inset 陰影改成同寬的內側外框（Figma 的內陰影只靠 spread 畫不出來）', () => {
    const f = ring('rgb(131, 223, 151) 0px 0px 0px 2px inset')
    expect(f.strokes).toEqual([{ type: 'SOLID', color: { r: 131 / 255, g: 223 / 255, b: 151 / 255, a: 1 } }])
    expect(f.strokeWeights).toEqual([2, 2, 2, 2])
    expect(f.effects).toEqual([])
  })

  it('其他陰影保留；已經有 border 的不改', () => {
    const f = ring('rgb(131, 223, 151) 0px 0px 0px 2px inset, rgba(0, 0, 0, 0.1) 0px 4px 8px 0px')
    expect(f.strokeWeights).toEqual([2, 2, 2, 2])
    expect(f.effects).toHaveLength(1)
    expect(f.effects[0]!.type).toBe('DROP_SHADOW')
    const bordered = ring('rgb(131, 223, 151) 0px 0px 0px 2px inset', {
      'border-top-width': '1px', 'border-right-width': '1px', 'border-bottom-width': '1px', 'border-left-width': '1px',
      'border-top-color': 'rgb(0, 0, 0)', 'border-right-color': 'rgb(0, 0, 0)', 'border-bottom-color': 'rgb(0, 0, 0)', 'border-left-color': 'rgb(0, 0, 0)',
    })
    expect(bordered.strokeWeights).toEqual([1, 1, 1, 1])
    expect(bordered.effects.map(e => e.type)).toEqual(['INNER_SHADOW'])
  })

  it('有模糊或位移的 inset 陰影維持內陰影', () => {
    expect(ring('rgb(0, 0, 0) 0px 2px 4px 0px inset').effects.map(e => e.type)).toEqual(['INNER_SHADOW'])
  })
})

describe('expandFontFamilies', () => {
  it('展開字型後綴', () => {
    expect(expandFontFamilies(['LINE Seed TW_TTF', 'PingFang TC'])).toEqual(['LINE Seed TW', 'LINE Seed TW_TTF', 'PingFang TC'])
  })
  it('無後綴不變', () => {
    expect(expandFontFamilies(['Inter'])).toEqual(['Inter'])
  })
  it('去重並保留第一次出現', () => {
    expect(expandFontFamilies(['Foo-OTF', 'Foo'])).toEqual(['Foo', 'Foo-OTF'])
  })
  it('text run 的 families 用展開結果', () => {
    const t = raw({ tag: 'p', rect: { x: 0, y: 0, width: 100, height: 20 }, style: { 'font-family': '"LINE Seed TW_TTF", sans-serif', 'font-size': '16px', 'font-weight': '400' }, text: { characters: 'Hi', runs: [{ start: 0, end: 2, style: {} }] } })
    const out = toDrawDoc(doc(vp(raw({ tag: 'body', rect: { x: 0, y: 0, width: 1440, height: 100 }, children: [t] }))))
    expect(out.fontsWanted[0]!.families).toEqual(['LINE Seed TW', 'LINE Seed TW_TTF', 'sans-serif'])
  })
})

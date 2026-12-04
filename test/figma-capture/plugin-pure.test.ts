import { describe, expect, it } from 'vitest'
import {
  collectionLabel, compareVersions, locateOverride, uniqueName, effectiveSizing, hoverReaction, splitPath, variantName, fitWithin, formatDateTime, gradientTransform, hostnameOf,
  IMAGE_PLACEHOLDER, ImageWait, nextFreeOffset, pageName, sniffImageType, textPaint, textStyleName, toFigmaEffect, toFigmaPaint, versionStatus,
} from '../../figma-plugin/src/render/pure'
import type { DrawFrame, DrawNode } from '~~/layers/tools/shared/figma-capture/types'

type T = [[number, number, number], [number, number, number]]

/** 把節點正規化座標 (x,y) 套上 transform，得到漸層空間座標 [u, v]。 */
const apply = (t: T, x: number, y: number) => [
  t[0][0] * x + t[0][1] * y + t[0][2],
  t[1][0] * x + t[1][1] * y + t[1][2],
]
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 6))

describe('gradientTransform (linear, CSS angle)', () => {
  it('90deg (to right) is the identity on a square', () => {
    close(gradientTransform('GRADIENT_LINEAR', 90, 100, 100).flat(), [1, 0, 0, 0, 1, 0])
  })
  it('180deg (to bottom, CSS default) runs top → bottom', () => {
    const t = gradientTransform('GRADIENT_LINEAR', 180, 200, 100)
    expect(apply(t, 0.5, 0)[0]).toBeCloseTo(0, 6)
    expect(apply(t, 0.5, 1)[0]).toBeCloseTo(1, 6)
    expect(apply(t, 0, 0.5)[0]).toBeCloseTo(0.5, 6)   // 水平方向不影響位置
  })
  it('0deg (to top) runs bottom → top', () => {
    const t = gradientTransform('GRADIENT_LINEAR', 0, 100, 100)
    expect(apply(t, 0.5, 1)[0]).toBeCloseTo(0, 6)
    expect(apply(t, 0.5, 0)[0]).toBeCloseTo(1, 6)
  })
  it('270deg (to left) runs right → left', () => {
    const t = gradientTransform('GRADIENT_LINEAR', 270, 100, 50)
    expect(apply(t, 1, 0.5)[0]).toBeCloseTo(0, 6)
    expect(apply(t, 0, 0.5)[0]).toBeCloseTo(1, 6)
  })
  it('45deg on a non-square box hits the corners like CSS (gradient line = |w sin| + |h cos|)', () => {
    const t = gradientTransform('GRADIENT_LINEAR', 45, 300, 100)
    expect(apply(t, 0, 1)[0]).toBeCloseTo(0, 6)   // 左下角 = 0%
    expect(apply(t, 1, 0)[0]).toBeCloseTo(1, 6)   // 右上角 = 100%
    expect(apply(t, 0.5, 0.5)[0]).toBeCloseTo(0.5, 6)
  })
  it('is never a reflection (positive determinant)', () => {
    for (const a of [0, 30, 90, 135, 200, 315]) {
      const t = gradientTransform('GRADIENT_LINEAR', a, 320, 90)
      expect(t[0][0] * t[1][1] - t[0][1] * t[1][0]).toBeGreaterThan(0)
    }
  })
})

describe('gradientTransform (radial)', () => {
  it('centres the gradient and reaches the corners (farthest-corner)', () => {
    const t = gradientTransform('GRADIENT_RADIAL', 180, 100, 100)
    close(apply(t, 0.5, 0.5), [0.5, 0.5])
    const [u, v] = apply(t, 1, 1)
    expect(Math.hypot(u! - 0.5, v! - 0.5)).toBeCloseTo(0.5, 6)
  })
})

describe('toFigmaPaint', () => {
  it('maps SOLID alpha to paint opacity', () => {
    expect(toFigmaPaint({ type: 'SOLID', color: { r: 1, g: 0.5, b: 0, a: 0.25 } }, 10, 10))
      .toEqual({ type: 'SOLID', color: { r: 1, g: 0.5, b: 0 }, opacity: 0.25 })
  })
  it('maps gradient stops and transform', () => {
    const p = toFigmaPaint({
      type: 'GRADIENT_LINEAR', angleDeg: 90,
      stops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 0.5 } }],
    }, 50, 50) as any
    expect(p.type).toBe('GRADIENT_LINEAR')
    expect(p.gradientStops).toEqual([
      { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
      { position: 1, color: { r: 0, g: 0, b: 1, a: 0.5 } },
    ])
    close(p.gradientTransform.flat(), [1, 0, 0, 0, 1, 0])
  })
  it('漸層字只在 paintBox 範圍內走完漸層（文字節點 360×100，漸層字在左邊 144×50）', () => {
    const run = {
      color: { r: 0, g: 0, b: 0, a: 1 },
      paint: { type: 'GRADIENT_LINEAR' as const, angleDeg: 90, stops: [{ position: 0, color: { r: 1, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 0, g: 0, b: 1, a: 1 } }] },
      paintBox: [0, 0, 144, 50] as [number, number, number, number],
    }
    const p = textPaint(run, 360, 100) as any
    expect(p.type).toBe('GRADIENT_LINEAR')
    const [[a, b, c]] = p.gradientTransform
    // 節點正規化座標 u = 144/360 = 0.4 的地方剛好是漸層終點
    expect(a * 0.4 + b * 0.25 + c).toBeCloseTo(1)
    expect(a * 0 + b * 0.25 + c).toBeCloseTo(0)
    // 沒有漸層 → 純色
    expect(textPaint({ color: { r: 1, g: 0, b: 0, a: 0.5 } }, 10, 10)).toEqual({ type: 'SOLID', color: { r: 1, g: 0, b: 0 }, opacity: 0.5 })
  })
  it('uses a grey placeholder for IMAGE until the hash is known, then an image paint', () => {
    const img = { type: 'IMAGE', imageId: 'abc', scaleMode: 'TILE' } as const
    expect(toFigmaPaint(img, 10, 10)).toEqual(IMAGE_PLACEHOLDER)
    expect(toFigmaPaint(img, 10, 10, 'hash1')).toEqual({ type: 'IMAGE', imageHash: 'hash1', scaleMode: 'TILE' })
  })
})

describe('toFigmaEffect', () => {
  it('maps drop shadows', () => {
    expect(toFigmaEffect({ type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 0.2 }, x: 2, y: 4, blur: 8, spread: 1 })).toEqual({
      type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 0.2 }, offset: { x: 2, y: 4 }, radius: 8, spread: 1,
      visible: true, blendMode: 'NORMAL', showShadowBehindNode: false,
    })
  })
  it('maps inner shadows without showShadowBehindNode', () => {
    expect(toFigmaEffect({ type: 'INNER_SHADOW', color: { r: 1, g: 1, b: 1, a: 1 }, x: 0, y: 1, blur: 0, spread: 0 })).toEqual({
      type: 'INNER_SHADOW', color: { r: 1, g: 1, b: 1, a: 1 }, offset: { x: 0, y: 1 }, radius: 0, spread: 0,
      visible: true, blendMode: 'NORMAL',
    })
  })
})

describe('versions', () => {
  it('compares numerically per segment', () => {
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1)
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1)
    expect(compareVersions('2', '1.9')).toBe(1)
  })
  it('classifies the local version against the server', () => {
    expect(versionStatus('1.0.0', { latest: '1.0.0', minSupported: '1.0.0' })).toBe('ok')
    expect(versionStatus('1.0.0', { latest: '1.1.0', minSupported: '1.0.0' })).toBe('outdated')
    expect(versionStatus('1.0.0', { latest: '1.2.0', minSupported: '1.1.0' })).toBe('unsupported')
  })
})

describe('sniffImageType', () => {
  it('recognises PNG / JPEG / GIF by magic bytes', () => {
    expect(sniffImageType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffImageType(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe('image/gif')
  })
  it('returns null for WebP, SVG and short input', () => {
    expect(sniffImageType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBeNull()
    expect(sniffImageType(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
    expect(sniffImageType(new Uint8Array([0x89]))).toBeNull()
  })
})

describe('fitWithin', () => {
  it('keeps small images as-is', () => {
    expect(fitWithin(800, 600, 4096)).toEqual({ width: 800, height: 600, scale: 1 })
  })
  it('scales the long side down to the limit', () => {
    expect(fitWithin(1000, 8192, 4096)).toEqual({ width: 500, height: 4096, scale: 0.5 })
  })
})

describe('effectiveSizing', () => {
  const ctx = { parentHasLayout: true, absolute: false, canHug: true }
  it('keeps FILL only inside an auto-layout parent and for flow children', () => {
    expect(effectiveSizing('FILL', ctx)).toBe('FILL')
    expect(effectiveSizing('FILL', { ...ctx, parentHasLayout: false })).toBe('FIXED')
    expect(effectiveSizing('FILL', { ...ctx, absolute: true })).toBe('FIXED')
  })
  it('keeps HUG only when the node can hug', () => {
    expect(effectiveSizing('HUG', ctx)).toBe('HUG')
    expect(effectiveSizing('HUG', { ...ctx, canHug: false })).toBe('FIXED')
  })
  it('passes FIXED through', () => {
    expect(effectiveSizing('FIXED', ctx)).toBe('FIXED')
  })
})

describe('naming', () => {
  it('extracts the hostname without URL()', () => {
    expect(hostnameOf('https://www.example.com:8080/a/b?c=1')).toBe('www.example.com')
    expect(hostnameOf('http://user:pw@localhost/x')).toBe('localhost')
    expect(hostnameOf('not a url')).toBe('not a url')
  })
  it('formats local date time as YYYY-MM-DD HH:mm', () => {
    expect(formatDateTime(new Date(2026, 9, 3, 7, 5))).toBe('2026-10-03 07:05')
  })
  it('builds the page name', () => {
    expect(pageName('https://dycup.com.tw/zh/', new Date(2026, 9, 23, 14, 30))).toBe('dycup.com.tw 2026-10-23 14:30')
  })
})

describe('ImageWait', () => {
  const ids = ['a', 'b', 'c', 'd']
  it('only requests images that are not already failed, and seeds done with them', () => {
    const w = new ImageWait(ids, id => id === 'b')
    expect(w.requested).toEqual(['a', 'c', 'd'])
    expect(w.preFailed).toEqual(['b'])
    expect({ done: w.done, total: w.total, finished: w.finished }).toEqual({ done: 1, total: 4, finished: false })
  })
  it('counts each requested image once and finishes when all are settled', () => {
    const w = new ImageWait(ids, id => id === 'b')
    expect(w.settle('a')).toBe(true)
    expect(w.settle('a')).toBe(false)   // 重複
    expect(w.settle('b')).toBe(false)   // 本來就失敗、沒有要
    expect(w.settle('zzz')).toBe(false) // 不認識
    expect(w.done).toBe(2)
    w.settle('c')
    w.settle('d')
    expect(w.finished).toBe(true)
    expect(w.done).toBe(4)
  })
  it('is finished immediately when nothing needs downloading', () => {
    expect(new ImageWait([], () => false).finished).toBe(true)
    expect(new ImageWait(['a'], () => true).finished).toBe(true)
  })
  it('expire() returns the still-pending images once and finishes', () => {
    const w = new ImageWait(ids, () => false)
    w.settle('c')
    expect(w.expire()).toEqual(['a', 'b', 'd'])
    expect(w.finished).toBe(true)
    expect(w.done).toBe(4)
    expect(w.expire()).toEqual([])
    expect(w.settle('a')).toBe(false)   // 逾時後才回來的圖不再處理
  })
})

describe('樣式命名', () => {
  it('collectionLabel：沒撞名用原名；撞名加日期；再撞加序號', () => {
    const now = new Date(2026, 9, 28, 14, 30)
    expect(collectionLabel('Colors', [], now)).toBe('Colors')
    expect(collectionLabel('Colors', ['Colors'], now)).toBe('Colors (10/28 14:30)')
    expect(collectionLabel('Colors', ['Colors', 'Colors (10/28 14:30)'], now)).toBe('Colors (10/28 14:30) 2')
    expect(collectionLabel('Colors', ['Colors', 'Colors (10/28 14:30)', 'Colors (10/28 14:30) 2'], now)).toBe('Colors (10/28 14:30) 3')
  })
  it('collectionLabel：月、日、時、分補零', () => {
    expect(collectionLabel('Typography', ['Typography'], new Date(2026, 0, 5, 9, 7))).toBe('Typography (01/05 09:07)')
  })
  it('textStyleName：fallback 模式加 Desktop/ 或 Mobile/ 前綴', () => {
    expect(textStyleName('Heading/H1', null)).toBe('Heading/H1')
    expect(textStyleName('Heading/H1', 'desktop')).toBe('Desktop/Heading/H1')
    expect(textStyleName('Body/Regular', 'mobile')).toBe('Mobile/Body/Regular')
  })
})

describe('元件與原型互動', () => {
  it('splitPath', () => {
    expect(splitPath('0.2.1')).toEqual([0, 2, 1])
    expect(splitPath('3')).toEqual([3])
    expect(splitPath('a.b')).toEqual([])
    expect(splitPath('')).toEqual([])
    expect(splitPath('0..1')).toEqual([])
    expect(splitPath('-1.2')).toEqual([])
  })
  it('variantName', () => {
    expect(variantName({ viewport: 'mobile', state: 'Hover' })).toBe('Viewport=Mobile, State=Hover')
    expect(variantName({ viewport: 'desktop', state: 'Default' })).toBe('Viewport=Desktop, State=Default')
  })
  it('hoverReaction：有時長是 SMART_ANIMATE 0.3 秒；沒有是 null', () => {
    const a = hoverReaction('1:2', 300)
    expect(a.trigger).toEqual({ type: 'ON_HOVER' })
    expect(a.actions).toEqual([{
      type: 'NODE', destinationId: '1:2', navigation: 'CHANGE_TO',
      transition: { type: 'SMART_ANIMATE', easing: { type: 'EASE_OUT' }, duration: 0.3 },
      preserveScrollPosition: false,
    }])
    const b = hoverReaction('1:2')
    expect(b.actions?.[0]).toMatchObject({ type: 'NODE', destinationId: '1:2', navigation: 'CHANGE_TO', transition: null })
  })
})

describe('locateOverride', () => {
  // Draw 樹只用到 kind / children / componentId / variant；Figma 這邊只用到 type / children
  const df = (...children: DrawNode[]) => ({ kind: 'frame', children }) as unknown as DrawFrame
  const dt = () => ({ kind: 'text' }) as unknown as DrawNode
  const di = (componentId: string) => ({ kind: 'instance', componentId, variant: { viewport: 'desktop', state: 'Default' } }) as unknown as DrawNode
  type N = { type: string; name?: string; children?: N[] }
  const fn = (name: string, ...children: N[]): N => ({ type: 'FRAME', name, children })
  const tn = (name: string): N => ({ type: 'TEXT', name })

  const inner = df(dt(), dt())
  const masters: Record<string, DrawFrame> = { inner }
  const master = (id: string) => masters[id]

  it('照 index 走下去，拿到對應的 Figma 節點與 Draw 節點', () => {
    const draw = df(dt(), df(dt(), dt()))
    const inst = fn('inst', tn('a'), fn('b', tn('b0'), tn('b1')))
    const hit = locateOverride(inst, draw, [1, 1], master)
    expect(hit?.node.name).toBe('b1')
    expect(hit?.draw.kind).toBe('text')
  })

  it('經過巢狀實例時改用它主元件的 Draw 樹', () => {
    const draw = df(dt(), di('inner'))
    const inst = fn('inst', tn('a'), { type: 'INSTANCE', name: 'nested', children: [tn('n0'), tn('n1')] })
    const hit = locateOverride(inst, draw, [1, 1], master)
    expect(hit?.node.name).toBe('n1')
    expect(hit?.draw).toBe(inner.children[1])
  })

  it('找不到巢狀實例的主元件、index 超出範圍、路徑穿過沒有子層的節點、空路徑、沒有主元件 → null', () => {
    const inst = fn('inst', tn('a'), { type: 'INSTANCE', name: 'nested', children: [tn('n0')] })
    expect(locateOverride(inst, df(dt(), di('missing')), [1, 0], master)).toBeNull()
    expect(locateOverride(inst, df(dt(), di('inner')), [5], master)).toBeNull()
    expect(locateOverride(inst, df(dt(), di('inner')), [1, 1], master)).toBeNull()   // Figma 那邊只有一個子層
    expect(locateOverride(inst, df(dt(), di('inner')), [0, 0], master)).toBeNull()   // 文字沒有子層
    expect(locateOverride(inst, df(dt()), [], master)).toBeNull()
    expect(locateOverride(inst, undefined, [0], master)).toBeNull()
  })
})

describe('uniqueName', () => {
  it('重複的名稱依序加 " 2"、" 3"', () => {
    const used = new Set<string>()
    expect(['A', 'A', 'B', 'A'].map(n => uniqueName(n, used))).toEqual(['A', 'A 2', 'B', 'A 3'])
  })
})

describe('nextFreeOffset（匯入到既有頁面的擺放位置）', () => {
  it('空頁面從 0 開始', () => { expect(nextFreeOffset([], 400)).toBe(0) })
  it('排在最右邊的內容後面隔 gap，負座標與重疊都照最遠的邊', () => {
    expect(nextFreeOffset([{ start: 0, size: 1440 }, { start: 1640, size: 390 }], 400)).toBe(2430)
    expect(nextFreeOffset([{ start: -500, size: 100 }, { start: 200, size: 50 }], 80)).toBe(330)
  })
})

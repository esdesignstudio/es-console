import { describe, expect, it } from 'vitest'
import {
  parseBackgroundLayers,
  parseBoxShadow,
  parseColor,
  parseGradient,
  parsePx,
} from '~~/layers/tools/server/utils/figmaCapture/css'

describe('parseColor', () => {
  it('rgb / rgba / transparent', () => {
    expect(parseColor('rgb(51, 51, 51)')).toEqual({ r: 0.2, g: 0.2, b: 0.2, a: 1 })
    expect(parseColor('rgba(0 0 0 / 0.5)')).toEqual({ r: 0, g: 0, b: 0, a: 0.5 })
    expect(parseColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 })
  })
  it('hex', () => {
    expect(parseColor('#fff')).toEqual({ r: 1, g: 1, b: 1, a: 1 })
    expect(parseColor('#00000080')!.a).toBeCloseTo(0.502, 2)
  })
  it('oklch / oklab / color(srgb)', () => {
    const g = parseColor('oklch(0.56 0.17 142)')!
    // 標準 OKLab 矩陣算出 g≈139（brief 原寫 >140 過嚴），重點是綠色主導
    expect(Math.round(g.g * 255)).toBeGreaterThan(130)
    expect(g.g).toBeGreaterThan(g.r + 0.3)
    expect(g.g).toBeGreaterThan(g.b)
    const lab = parseColor('oklab(1 0 0)')!
    expect(lab.r).toBeCloseTo(1, 2)
    expect(parseColor('color(srgb 1 0 0 / 0.5)')).toEqual({ r: 1, g: 0, b: 0, a: 0.5 })
  })
  it('unparseable → null', () => {
    expect(parseColor('banana')).toBeNull()
  })
})

describe('parsePx', () => {
  it('parses', () => {
    expect(parsePx('12.5px')).toBe(12.5)
    expect(parsePx('normal')).toBe(0)
    expect(parsePx('auto')).toBe(0)
    expect(parsePx('')).toBe(0)
  })
})

describe('parseBoxShadow', () => {
  it('multiple + inset', () => {
    expect(parseBoxShadow('rgba(0, 0, 0, 0.1) 0px 4px 12px -2px, rgb(0, 0, 0) 0px 0px 0px 1px inset')).toEqual([
      { type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 0.1 }, x: 0, y: 4, blur: 12, spread: -2 },
      { type: 'INNER_SHADOW', color: { r: 0, g: 0, b: 0, a: 1 }, x: 0, y: 0, blur: 0, spread: 1 },
    ])
  })
  it('none', () => {
    expect(parseBoxShadow('none')).toEqual([])
  })
})

describe('parseGradient', () => {
  it('linear to right with positions', () => {
    const lg = parseGradient('linear-gradient(to right, rgb(255, 0, 0), rgb(0, 0, 255) 80%)')!
    expect(lg).toMatchObject({ type: 'GRADIENT_LINEAR', angleDeg: 90, stops: [{ position: 0 }, { position: 0.8 }] })
  })
  it('distributes stops without position', () => {
    const lg = parseGradient('linear-gradient(90deg, red, rgb(0,255,0), blue)') as any
    expect(lg.stops.map((s: any) => s.position)).toEqual([0, 0.5, 1])
  })
  it('radial', () => {
    expect(parseGradient('radial-gradient(circle, rgb(255,0,0), rgb(0,0,255))')).toMatchObject({ type: 'GRADIENT_RADIAL' })
  })
  it('closest-side 的橢圓放射漸層：停駐點縮到 1/√2（外掛畫的是延伸到四角），外圈補最後的顏色', () => {
    const g = parseGradient('radial-gradient(closest-side, rgba(0, 0, 0, 1) 0%, rgba(0, 0, 0, 0) 100%)') as any
    expect(g.stops.map((s: any) => +s.position.toFixed(4))).toEqual([0, 0.7071, 1])
    expect(g.stops.map((s: any) => s.color.a)).toEqual([1, 0, 0])
    const far = parseGradient('radial-gradient(rgb(0, 0, 0) 0%, rgba(0, 0, 0, 0) 100%)') as any
    expect(far.stops.map((s: any) => s.position)).toEqual([0, 1])
  })
  it('non-gradient → null', () => {
    expect(parseGradient('url(a.png)')).toBeNull()
  })
})

describe('parseBackgroundLayers', () => {
  it('splits on top-level commas', () => {
    expect(parseBackgroundLayers('url("a,b.png"), linear-gradient(red, blue)')).toEqual(['url("a,b.png")', 'linear-gradient(red, blue)'])
  })
})

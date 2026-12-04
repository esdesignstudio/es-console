import type { RGBA } from '~~/layers/tools/shared/figma-capture/types'

// OKLab / OKLCH 轉換（Björn Ottosson 標準版）。矩陣跟 css.ts 的 oklabToRgba 是同一組，方向相反。

function srgbDecode(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

export function toOklab(c: RGBA): { L: number; a: number; b: number } {
  const r = srgbDecode(c.r), g = srgbDecode(c.g), b = srgbDecode(c.b)
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  }
}

/** H 單位是度，0..360；灰色（C≈0）的 H 沒有意義，回 0 */
export function toOklch(c: RGBA): { L: number; C: number; H: number } {
  const { L, a, b } = toOklab(c)
  const C = Math.hypot(a, b)
  let H = Math.atan2(b, a) * 180 / Math.PI
  if (H < 0) H += 360
  return { L, C, H: C < 1e-4 ? 0 : H }
}

/** OKLab 歐氏距離，不含 alpha */
export function oklabDistance(x: RGBA, y: RGBA): number {
  const p = toOklab(x), q = toOklab(y)
  return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b)
}

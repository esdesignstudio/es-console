// 純函式：CSS font-family → Figma 可用字型。SC server 與 Figma plugin 共用，勿引入 Node/Nuxt 依賴。

export type AvailableFont = { family: string; style: string }
export type ResolvedFont = { family: string; style: string; substitutedFrom: string | null }

const GENERICS = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif',
  'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong',
])

const WEIGHT_BY_NAME: Record<string, number> = {
  thin: 100, hairline: 100,
  extralight: 200, ultralight: 200,
  light: 300,
  regular: 400, normal: 400, book: 400, roman: 400,
  medium: 500,
  semibold: 600, demibold: 600,
  bold: 700,
  extrabold: 800, ultrabold: 800, heavy: 800,
  black: 900,
}

export function parseFontFamilyList(v: string): string[] {
  return v
    .split(',')
    .map(s => s.trim().replace(/^["']|["']$/g, '').trim())
    .filter(Boolean)
}

/** 'Bold Italic' → { weight: 700, italic: true }；無法辨識的 style（如 Condensed）回傳 null。 */
function parseStyle(style: string): { weight: number; italic: boolean } | null {
  const italic = /italic|oblique/i.test(style)
  const key = style.replace(/italic|oblique/gi, '').replace(/[\s_-]+/g, '').toLowerCase()
  if (key === '') return { weight: 400, italic }
  const weight = WEIGHT_BY_NAME[key]
  return weight === undefined ? null : { weight, italic }
}

function pickStyle(styles: string[], weight: number, italic: boolean): string {
  const parsed = styles
    .map(style => ({ style, p: parseStyle(style) }))
    .filter((x): x is { style: string; p: { weight: number; italic: boolean } } => x.p !== null)
  if (!parsed.length) return styles[0]!
  // 字重優先於 italic：先在 (要 italic 時全部 / 不要時非 italic) 內找最接近字重，差距相同取較重者
  const nonItalic = parsed.filter(x => !x.p.italic)
  const pool = !italic && nonItalic.length ? nonItalic : parsed
  let best = pool[0]!
  for (const c of pool) {
    const dc = Math.abs(c.p.weight - weight)
    const db = Math.abs(best.p.weight - weight)
    if (dc < db || (dc === db && c.p.weight > best.p.weight)) best = c
  }
  const sameWeight = parsed.filter(x => x.p.weight === best.p.weight)
  const preferred = sameWeight.find(x => x.p.italic === italic) ?? best
  return preferred.style
}

export const CJK = /[㐀-鿿豈-﫿]/

function wantsSerif(families: string[]): boolean {
  return families.some(f => f.toLowerCase() === 'serif' || (!GENERICS.has(f.toLowerCase()) && /serif|ming|明/i.test(f)))
}

export function resolveFont(
  families: string[],
  weight: number,
  italic: boolean,
  available: AvailableFont[],
  sampleText: string,
): ResolvedFont {
  const byFamily = new Map<string, string[]>()
  for (const a of available) {
    const k = a.family.toLowerCase()
    byFamily.set(k, [...(byFamily.get(k) ?? []), a.style])
  }
  const canonical = new Map(available.map(a => [a.family.toLowerCase(), a.family]))

  for (const f of families) {
    const k = f.toLowerCase()
    const styles = byFamily.get(k)
    if (styles?.length) {
      return { family: canonical.get(k)!, style: pickStyle(styles, weight, italic), substitutedFrom: null }
    }
  }

  const family = CJK.test(sampleText) ? (wantsSerif(families) ? 'Noto Serif TC' : 'Noto Sans TC') : 'Inter'
  const styles = byFamily.get(family.toLowerCase()) ?? []
  return {
    family,
    style: styles.length ? pickStyle(styles, weight, italic) : 'Regular',
    substitutedFrom: families[0] ?? null,
  }
}

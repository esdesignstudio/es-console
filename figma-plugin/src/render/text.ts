// 字型解析 / 載入，以及 DrawText → TextNode
import { CJK, resolveFont, type AvailableFont } from '../../../layers/tools/shared/figma-capture/fonts'
import type { DrawNode, DrawText, DrawTextRun, ViewportKey } from '../../../layers/tools/shared/figma-capture/types'
import type { RenderContext } from './context'
import { textPaint } from './pure'
import { bindPaint, textStyleFor, type TokenRefs } from './tokens'

export const FALLBACK: FontName = { family: 'Inter', style: 'Regular' }

export type RunFont = Pick<DrawTextRun, 'families' | 'weight' | 'italic'>

/** resolveFont 依樣本文字是否含中日韓字決定替代字型 → 快取 key 要含這一位 */
const runKey = (r: RunFont, cjk: boolean) => `${r.families.join('|')}#${r.weight}#${r.italic}#${cjk ? 1 : 0}`
const fontName = (f: FontName) => `${f.family} ${f.style}`

/** 有效的 run（範圍在文字長度內）與它那段文字；文字節點和實例的文字覆寫共用 */
export function runsOf(text: Pick<DrawText, 'characters' | 'runs'>): { run: DrawTextRun; sample: string }[] {
  const len = text.characters.length
  return text.runs
    .filter(r => r.end > r.start && r.start < len)
    .map(run => ({ run, sample: text.characters.slice(run.start, Math.min(run.end, len)) }))
}

/** 樹裡所有要排的文字：文字節點，以及實例的文字覆寫（覆寫的字型也要先載好） */
function* textNodes(n: DrawNode): Generator<Pick<DrawText, 'characters' | 'runs'>> {
  if (n.kind === 'text') yield n
  else if (n.kind === 'frame') for (const c of n.children) yield* textNodes(c)
  else if (n.kind === 'instance') {
    for (const o of Object.values(n.overrides)) {
      if (o.characters !== undefined && o.runs) yield { characters: o.characters, runs: o.runs }
    }
  }
}

export class FontCache {
  private byKey = new Map<string, FontName>()
  readonly missing = new Map<string, { from: string; to: string }>()   // key = "from→to"，去重
  private substituted = new Set<string>()                                // 已記錄替代的 run 簽章

  /**
   * listAvailableFontsAsync 一次 → 每種 run 簽章 resolveFont 一次 → 去重 loadFontAsync。
   * fontsWanted 沒有樣本文字，所以直接掃樹裡的 run（同一份清單再加上 CJK 位元）。
   * extra：樹以外也要用到的字型（文字樣式的代表 run + 代表文字），之後 get() 才拿得到已載入的字型。
   */
  async prepare(
    roots: DrawNode[],
    onProgress: (done: number, total: number) => void,
    extra: { run: RunFont; sample: string }[] = [],
  ): Promise<void> {
    const available: AvailableFont[] = (await figma.listAvailableFontsAsync())
      .map(f => ({ family: f.fontName.family, style: f.fontName.style }))

    const wanted = new Map<string, FontName>()
    const want = (run: RunFont, sample: string) => {
      const key = runKey(run, CJK.test(sample))
      if (this.byKey.has(key)) return
      const r = resolveFont(run.families, run.weight, run.italic, available, sample)
      const font = { family: r.family, style: r.style }
      if (r.substitutedFrom) {
        this.addMissing(r.substitutedFrom, font)
        this.substituted.add(key)
      }
      this.byKey.set(key, font)
      wanted.set(fontName(font), font)
    }
    for (const root of roots) {
      for (const t of textNodes(root)) {
        for (const { run, sample } of runsOf(t)) want(run, sample)
      }
    }
    for (const { run, sample } of extra) want(run, sample)
    wanted.set(fontName(FALLBACK), FALLBACK)

    const total = wanted.size
    let done = 0
    const failed = new Set<string>()
    await Promise.all([...wanted.values()].map(async (f) => {
      try {
        await figma.loadFontAsync(f)
      } catch {
        failed.add(fontName(f))
      }
      onProgress(++done, total)
    }))
    if (!failed.size) return
    // 載入失敗 → 改用 Inter Regular；已記錄的替代改指向實際用到的字型
    for (const [k, m] of [...this.missing]) {
      if (!failed.has(m.to)) continue
      this.missing.delete(k)
      this.addMissing(m.from, FALLBACK)
    }
    for (const [key, f] of this.byKey) {
      if (!failed.has(fontName(f))) continue
      if (!this.substituted.has(key)) this.addMissing(fontName(f), FALLBACK)
      this.byKey.set(key, FALLBACK)
    }
  }

  get(run: RunFont, sample: string): FontName {
    return this.byKey.get(runKey(run, CJK.test(sample))) ?? FALLBACK
  }

  private addMissing(from: string, to: FontName): void {
    const toName = fontName(to)
    this.missing.set(`${from}→${toName}`, { from, to: toName })
  }
}

const sameFont = (a: FontName, b: FontName) => a.family === b.family && a.style === b.style

export async function createTextNode(n: DrawText, ctx: RenderContext): Promise<TextNode> {
  const fonts = ctx.fonts
  const t = figma.createText()
  const runs = runsOf(n)
  // 先設已載入的預設字型，才能設 characters
  t.fontName = runs[0] ? fonts.get(runs[0].run, runs[0].sample) : FALLBACK
  t.characters = n.characters
  t.name = n.name || n.characters.slice(0, 40) || 'text'
  // 先定尺寸：漸層字的填色以文字節點的寬高為範圍（applyRuns 讀 t.width / t.height）
  t.resize(Math.max(n.width, 1), Math.max(n.height, 1))
  await applyRuns(t, n.runs, fonts, ctx.tokens, ctx.viewport)
  t.textAlignHorizontal = n.align
  t.opacity = n.opacity
  // 固定寬度、高度隨內容（在 Auto Layout 裡加一行字會把下方內容推開）
  t.textAutoResize = 'HEIGHT'
  return t
}

/**
 * 有文字樣式的 run：套樣式（字型、字級、行高、字距、大小寫都在樣式裡）→ 解析出的字型跟樣式不同時覆寫字型 → 再設底線 / 刪除線。
 * 沒有樣式的 run 照舊逐項設定。填色有 colorToken 就綁顏色變數；漸層字不綁。
 * t.characters 必須已經設好；實例的文字覆寫也用這個函式。
 */
export async function applyRuns(t: TextNode, runs: DrawTextRun[], fonts: FontCache, refs: TokenRefs | null, viewport: ViewportKey): Promise<void> {
  const len = t.characters.length
  for (const { run: r, sample } of runsOf({ characters: t.characters, runs })) {
    const s = r.start
    const e = Math.min(r.end, len)
    const font = fonts.get(r, sample)
    const style = textStyleFor(r, viewport, refs)
    if (style) {
      await t.setRangeTextStyleIdAsync(s, e, style.id)
      if (!sameFont(style.fontName, font)) t.setRangeFontName(s, e, font)
    } else {
      t.setRangeFontName(s, e, font)
      t.setRangeFontSize(s, e, Math.max(1, r.fontSize))
      t.setRangeLineHeight(s, e, r.lineHeightPx === null ? { unit: 'AUTO' } : { unit: 'PIXELS', value: Math.max(0, r.lineHeightPx) })
      t.setRangeLetterSpacing(s, e, { unit: 'PIXELS', value: r.letterSpacingPx })
      t.setRangeTextCase(s, e, r.textCase)
    }
    t.setRangeTextDecoration(s, e, r.decoration)
    // 漸層字的 textPaint 不是 SOLID，bindPaint 不會綁
    t.setRangeFills(s, e, [bindPaint(textPaint(r, t.width, t.height), r.colorToken, refs)])
  }
}

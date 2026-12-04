// DrawDocV2.tokens → Figma 變數（Colors、Typography 兩個集合）與文字樣式；畫圖時用這裡的 bind* / styleIdFor 套用
import type { DrawDocV2, DrawTextRun, DrawTextStyle, DrawTypographyToken, ViewportKey } from '../../../layers/tools/shared/figma-capture/types'
import { collectionLabel, textStyleName, uniqueName } from './pure'
import type { FontCache } from './text'

type Tokens = NonNullable<DrawDocV2['tokens']>

export interface TokenRefs {
  colors: Map<string, Variable>                 // colorToken id → COLOR 變數
  textStyles: Map<string, TextStyle>            // fallback 模式時 key 為 `${id}@desktop` / `${id}@mobile`
  typography: { collection: VariableCollection; desktop: string; mobile: string } | null   // null = fallback（沒有兩個 mode）
}

/** 文字樣式的代表 run：只用到字型相關欄位（FontCache 的 key 就是這幾個加上 sample 有沒有中日韓字） */
export const styleFont = (s: DrawTextStyle) => ({ families: s.families, weight: s.weight, italic: s.italic })

const VIEWPORTS: ViewportKey[] = ['desktop', 'mobile']

/** 這次匯入建出來的集合與文字樣式；出錯時照這份清單刪掉，不動檔案裡原有的 */
interface Created { collections: VariableCollection[]; styles: TextStyle[] }

/**
 * fonts 必須已經 prepare 過（含每個文字樣式的代表 run），否則 fontName 會設到沒載入的字型。
 * 中途出錯時，先刪掉這次建的集合（連同裡面的變數）與文字樣式，再把錯誤丟回去，由呼叫端改成不套用樣式。
 */
export async function createTokens(tokens: Tokens, fonts: FontCache, now: Date): Promise<TokenRefs> {
  const created: Created = { collections: [], styles: [] }
  try {
    return await buildTokens(tokens, fonts, now, created)
  } catch (e) {
    for (const s of created.styles) { try { s.remove() } catch { /* 已刪除就略過 */ } }
    for (const c of created.collections) { try { c.remove() } catch { /* 已刪除就略過 */ } }
    throw e
  }
}

async function buildTokens(tokens: Tokens, fonts: FontCache, now: Date, created: Created): Promise<TokenRefs> {
  const collections = await figma.variables.getLocalVariableCollectionsAsync()
  const collectionNames = collections.map(c => c.name)
  const refs: TokenRefs = { colors: new Map(), textStyles: new Map(), typography: null }

  // ---- Colors：一個 mode，每個 token 一個 COLOR 變數 ----
  if (tokens.colors.length) {
    const colors = figma.variables.createVariableCollection(collectionLabel('Colors', collectionNames, now))
    created.collections.push(colors)
    const modeId = colors.defaultModeId
    // 同一集合裡變數不能同名；伺服器端已去重，這裡再保險一次
    const used = new Set<string>()
    for (const t of tokens.colors) {
      const v = figma.variables.createVariable(uniqueName(t.name, used), colors, 'COLOR')
      v.setValueForMode(modeId, { r: t.value.r, g: t.value.g, b: t.value.b, a: t.value.a })
      refs.colors.set(t.id, v)
    }
  }

  if (!tokens.textStyles.length) return refs

  // ---- Typography：Desktop / Mobile 兩個 mode；addMode 失敗（例如 Starter 方案）就刪掉集合，改成 fallback ----
  const typoName = collectionLabel('Typography', collectionNames, now)
  const typo = figma.variables.createVariableCollection(typoName)
  const desktop = typo.defaultModeId
  try {
    typo.renameMode(desktop, 'Desktop')
    const mobile = typo.addMode('Mobile')
    refs.typography = { collection: typo, desktop, mobile }
    created.collections.push(typo)
  } catch {
    typo.remove()
  }

  const byId = new Map(tokens.typography.map(t => [t.id, t]))
  const styleNames = new Set((await figma.getLocalTextStylesAsync()).map(s => s.name))

  if (refs.typography) {
    const { collection, mobile } = refs.typography
    // 集合被加了日期後綴時，樣式也放到同名資料夾，第二次匯入不會跟第一次撞名
    const prefix = typoName === 'Typography' ? '' : `${typoName}/`
    const vars = new Map<string, { size: Variable; lineHeight: Variable | null }>()
    const used = new Set<string>()
    for (const t of tokens.typography) {
      const name = uniqueName(t.name, used)
      const size = figma.variables.createVariable(`${name}/Size`, collection, 'FLOAT')
      size.scopes = ['FONT_SIZE']
      size.setValueForMode(desktop, t.desktop.size)
      size.setValueForMode(mobile, t.mobile.size)
      let lineHeight: Variable | null = null
      // 行高是 normal 的不建變數，樣式用 Auto；只有一邊是 normal 時，那一邊的值退回字級的 1.2 倍（瀏覽器 normal 的近似）
      if (t.desktop.lineHeight !== null || t.mobile.lineHeight !== null) {
        lineHeight = figma.variables.createVariable(`${name}/Line Height`, collection, 'FLOAT')
        lineHeight.scopes = ['LINE_HEIGHT']
        lineHeight.setValueForMode(desktop, t.desktop.lineHeight ?? Math.round(t.desktop.size * 1.2))
        lineHeight.setValueForMode(mobile, t.mobile.lineHeight ?? Math.round(t.mobile.size * 1.2))
      }
      vars.set(t.id, { size, lineHeight })
    }
    for (const s of tokens.textStyles) {
      const t = byId.get(s.typography)
      if (!t) continue
      const style = makeStyle(`${prefix}${s.name}`, s, t.desktop, fonts, created)
      const v = vars.get(t.id)!
      style.setBoundVariable('fontSize', v.size)
      if (v.lineHeight) style.setBoundVariable('lineHeight', v.lineHeight)
      refs.textStyles.set(s.id, style)
    }
    return refs
  }

  // fallback：沒有 Typography 集合，用現有樣式的第一層資料夾算前綴；現有樣式已經有同名的，就當 Typography 被用過
  const folders = [...styleNames].map(n => n.split('/')[0]!)
  const plain = tokens.textStyles.flatMap(s => VIEWPORTS.map(vp => textStyleName(s.name, vp)))
  if (plain.some(n => styleNames.has(n))) folders.push('Typography')
  const label = collectionLabel('Typography', folders, now)
  const prefix = label === 'Typography' ? '' : `${label}/`
  for (const s of tokens.textStyles) {
    const t = byId.get(s.typography)
    if (!t) continue
    for (const vp of VIEWPORTS) {
      refs.textStyles.set(`${s.id}@${vp}`, makeStyle(`${prefix}${textStyleName(s.name, vp)}`, s, t[vp], fonts, created))
    }
  }
  return refs
}

function makeStyle(name: string, s: DrawTextStyle, m: DrawTypographyToken['desktop'], fonts: FontCache, created: Created): TextStyle {
  const style = figma.createTextStyle()
  created.styles.push(style)
  style.name = name
  style.fontName = fonts.get(styleFont(s), s.sample)
  style.fontSize = Math.max(1, m.size)
  style.lineHeight = m.lineHeight === null ? { unit: 'AUTO' } : { unit: 'PIXELS', value: Math.max(0, m.lineHeight) }
  style.letterSpacing = { unit: 'PIXELS', value: s.letterSpacingPx }
  style.textCase = s.textCase
  return style
}

/** 只綁 SOLID；顏色（含透明度）改由變數提供，所以 paint 自己的 opacity 設回 1，避免透明度乘兩次。 */
export function bindPaint(p: Paint, colorToken: string | undefined, refs: TokenRefs | null): Paint {
  const v = colorToken ? refs?.colors.get(colorToken) : undefined
  if (!v || p.type !== 'SOLID') return p
  return figma.variables.setBoundVariableForPaint({ ...p, opacity: 1 }, 'color', v)
}

/** 陰影顏色（RGBA）綁 COLOR 變數；沒有 colorToken 的不動。 */
export function bindEffect(e: Effect, colorToken: string | undefined, refs: TokenRefs | null): Effect {
  const v = colorToken ? refs?.colors.get(colorToken) : undefined
  if (!v || (e.type !== 'DROP_SHADOW' && e.type !== 'INNER_SHADOW')) return e
  return figma.variables.setBoundVariableForEffect(e, 'color', v)
}

/** 這段 run 在這個視窗要套的文字樣式；沒有 textStyle、沒整理樣式、或樣式沒建成時回傳 null。 */
export function textStyleFor(run: DrawTextRun, viewport: ViewportKey, refs: TokenRefs | null): TextStyle | null {
  if (!run.textStyle || !refs) return null
  const key = refs.typography ? run.textStyle : `${run.textStyle}@${viewport}`
  return refs.textStyles.get(key) ?? null
}

export function styleIdFor(run: DrawTextRun, viewport: ViewportKey, refs: TokenRefs | null): string | null {
  return textStyleFor(run, viewport, refs)?.id ?? null
}

/** 最外層 Desktop / Mobile frame 切到自己的 Typography mode；fallback 模式沒有 mode，不做事。 */
export function setFrameMode(frame: FrameNode | ComponentNode, viewport: ViewportKey, refs: TokenRefs | null): void {
  const t = refs?.typography
  if (!t) return
  frame.setExplicitVariableModeForCollection(t.collection, viewport === 'desktop' ? t.desktop : t.mobile)
}

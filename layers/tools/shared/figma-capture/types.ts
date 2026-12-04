export const CAPTURE_SCHEMA_VERSION = 1
export type ViewportKey = 'desktop' | 'mobile'
export interface Rect { x: number; y: number; width: number; height: number }   // 頁面座標

export interface MotionInfo {
  animations: { name: string; duration: string; delay: string; easing: string; iterationCount: string; fillMode: string }[]
  transitions: { property: string; duration: string; delay: string; easing: string }[]
  attrs: Record<string, string>        // data-aos*, data-scroll*, data-animate* 等
}
export interface TextRun { start: number; end: number; style: Record<string, string> }  // style = 文字相關 computed style
export interface RawNode {
  id: number
  tag: string                          // 小寫；偽元素為 '::before' / '::after'
  elId?: string
  dataName?: string                    // 元素的 data-name 屬性（圖層命名優先）
  classList: string[]
  path: string                         // 例 'body>main:nth-child(2)>section:nth-child(1)'
  rect: Rect
  style: Record<string, string>        // spec 5.3 列出的 computed style（kebab-case key）
  text?: { characters: string; runs: TextRun[] }   // 純文字區塊（見 Task 6 規則）
  image?: { imageId: string; objectFit: string }    // <img>/<video poster>/<iframe> 截圖
  svg?: string                         // inline SVG 或 svg 圖片原始碼
  backgroundImageIds?: string[]        // 對應 background-image 的 url()，依序
  motion?: MotionInfo
  dataComponent?: string               // 元素的 data-component 屬性（元件命名優先）
  hover?: Record<string, Record<string, string>>   // hover 時變動的樣式：key = 子孫 RawNode.path（含自己）
  children: RawNode[]
}
export interface FontUse { family: string; weight: string; style: string; source: 'google' | 'typekit' | 'custom' | 'system' }
export interface ImageAsset { imageId: string; url: string; contentType: string; bytes: number; ok: boolean; error?: string }
export interface ViewportCapture {
  viewport: ViewportKey; width: number; pageHeight: number; pageBackground: string
  fonts: FontUse[]; root: RawNode; gsapTweens?: { targets: string[]; vars: Record<string, unknown> }[]
  keyframes?: Record<string, string>   // animation 名稱 → @keyframes 規則的 cssText（第 5 階段用）
  ok: boolean; error?: string
}
export interface CaptureDoc {
  schemaVersion: 1; url: string; capturedAt: string
  viewports: Partial<Record<ViewportKey, ViewportCapture>>
  images: Record<string, ImageAsset>   // key = imageId（URL 的 sha1 前 16 碼）
}

export type RGBA = { r: number; g: number; b: number; a: number }   // 0..1
export type DrawPaint =
  | { type: 'SOLID'; color: RGBA; colorToken?: string }   // colorToken：顏色 token id（assignColorTokens 寫入）
  | { type: 'GRADIENT_LINEAR' | 'GRADIENT_RADIAL'; angleDeg: number; stops: { position: number; color: RGBA }[] }
  | { type: 'IMAGE'; imageId: string; scaleMode: 'FILL' | 'FIT' | 'CROP' | 'TILE' }
export interface DrawEffect { type: 'DROP_SHADOW' | 'INNER_SHADOW'; color: RGBA; x: number; y: number; blur: number; spread: number; colorToken?: string }
/** 顏色 token（樣式第 1 階段）：相近顏色合併後的一個 Figma 變數 */
export interface DrawColorToken { id: string; name: string; value: RGBA; uses: { text: number; background: number; border: number; shadow: number } }
/** 字級 token（樣式第 2 階段）：桌機 / 手機各一組字級與行高，配對後成為一個 Figma 變數集 */
export interface DrawTypographyToken {
  id: string; name: string
  desktop: { size: number; lineHeight: number | null }; mobile: { size: number; lineHeight: number | null }
}
/** 文字樣式：字級 token 加上字型、字重等；sample 是給外掛挑字型用的代表文字（≤ 20 字） */
export interface DrawTextStyle {
  id: string; name: string; typography: string   // → DrawTypographyToken.id
  families: string[]; weight: number; italic: boolean; letterSpacingPx: number
  textCase: DrawTextRun['textCase']; sample: string
}
export type Sizing = 'FIXED' | 'HUG' | 'FILL'
export interface DrawLayout {
  mode: 'HORIZONTAL' | 'VERTICAL'; gap: number; padding: [number, number, number, number] // t r b l
  primaryAlign: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN'; counterAlign: 'MIN' | 'CENTER' | 'MAX' | 'BASELINE'
  wrap: boolean; counterGap: number
}
interface DrawBase {
  name: string; x: number; y: number; width: number; height: number   // 相對父節點
  opacity: number; absolute: boolean; sizingH: Sizing; sizingV: Sizing
  rawId: number; motion?: MotionInfo                                  // 第 5 階段用，外掛第 1 階段忽略
  tag?: string                                                        // 來源元素的標籤（小寫），文字樣式命名用
}
export interface DrawFrame extends DrawBase {
  kind: 'frame'; layout: DrawLayout | null; fills: DrawPaint[]; strokes: DrawPaint[]
  strokeWeights: [number, number, number, number]; radii: [number, number, number, number] // tl tr br bl
  effects: DrawEffect[]; clip: boolean; children: DrawNode[]
}
export interface DrawTextRun {
  start: number; end: number; families: string[]; weight: number; italic: boolean; fontSize: number
  lineHeightPx: number | null; letterSpacingPx: number; color: RGBA
  colorToken?: string                  // 對應 color 的 token id；paint 是漸層時不設
  paint?: DrawPaint                    // background-clip: text 的漸層字；沒有時用 color
  paintBox?: [number, number, number, number]   // 漸層的範圍（相對文字節點的 x y w h）；沒有時是整個文字節點
  decoration: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH'; textCase: 'ORIGINAL' | 'UPPER' | 'LOWER' | 'TITLE'
  textStyle?: string                   // 文字樣式 id（assignTextStyles 寫入，對應 DrawTextStyle.id）
}
export interface DrawText extends DrawBase { kind: 'text'; characters: string; runs: DrawTextRun[]; align: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFIED' }
export interface DrawImage extends DrawBase { kind: 'image'; imageId: string; scaleMode: 'FILL' | 'FIT'; radii: [number, number, number, number] }
export interface DrawSvg extends DrawBase { kind: 'svg'; svg: string }
/** 實例覆寫：文字內容與 run、圖片 */
export interface DrawOverride { characters?: string; runs?: DrawTextRun[]; imageId?: string }
/** 元件實例（只會出現在 v2，外掛 ≥ 2.1.0）：位置、尺寸、sizing 照原節點 */
export interface DrawInstance extends DrawBase {
  kind: 'instance'; componentId: string; variant: { viewport: ViewportKey; state: 'Default' }
  overrides: Record<string, DrawOverride>   // key：主元件內的 index path，例 '0.2.1'；穿進巢狀 instance 時接著用該 instance 主元件內的 index
}
export type DrawNode = DrawFrame | DrawText | DrawImage | DrawSvg | DrawInstance
export interface DrawDoc {
  url: string; capturedAt: string
  pages: { viewport: ViewportKey; root: DrawFrame }[]
  images: Record<string, { contentType: string; ok: boolean }>
  fontsWanted: { families: string[]; weight: number; italic: boolean }[]   // 去重後，給外掛先載字型
}

/** 元件組的一個變體（元件階段）：某個視窗、某個狀態下的樣子 */
export interface DrawComponentVariant { viewport: ViewportKey; state: 'Default' | 'Hover'; root: DrawFrame; transitionMs?: number }
export interface DrawComponent { id: string; name: string; variants: DrawComponentVariant[] }
/** DrawDoc v2：外掛 ≥ 2.0.0 才會拿到；只新增可選欄位 */
export interface DrawDocV2 extends DrawDoc {
  version: 2
  tokens?: { colors: DrawColorToken[]; typography: DrawTypographyToken[]; textStyles: DrawTextStyle[]; colorLimitExceeded: boolean }
  components?: DrawComponent[]
  notes?: { notInstanced: number }
}

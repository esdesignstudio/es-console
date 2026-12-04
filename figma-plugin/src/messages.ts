// ui（iframe）↔ main（Figma 沙箱）的訊息協定。captureId 一路帶著，晚到的舊圖片訊息會被丟掉。
import type { DrawDoc, DrawDocV2 } from '../../layers/tools/shared/figma-capture/types'

/** 匯入到哪裡：新增一頁，或放進目前所在的頁面 */
export type ImportTarget = 'new' | 'current'

export type UiToMain =
  | { type: 'storage:get' }
  | { type: 'storage:set'; token: string; baseUrl: string }
  | { type: 'render'; captureId: string; doc: DrawDoc | DrawDocV2; target: ImportTarget }
  | { type: 'image'; captureId: string; imageId: string; bytes: Uint8Array | null }

export type Phase = 'fonts' | 'styles' | 'components' | 'nodes' | 'images' | 'done'

export interface RenderResult {
  pageId: string
  nodeCount: number
  missingFonts: { from: string; to: string }[]
  failedImages: number
  colorVariables: number
  textStyles: number
  colorLimitExceeded: boolean   // 顏色放寬到最寬仍超過 32 個，照現狀建立
  modeFallback: boolean         // 不能建兩個 mode，改成桌機、手機各一組文字樣式
  components: number            // Components Page 上的元件組數
  instances: number             // 匯入頁面上的實例數
  hoverComponents: number       // 有 Hover variant（含原型互動）的元件組數
  missingComponents: number     // 找不到主元件、畫成灰色方塊的實例數
  notInstanced: number          // 外觀或結構跟主元件不一致、照一般 Frame 畫的區塊數
  stylesFailed?: boolean        // 建變數 / 文字樣式時出錯，已刪掉這次建的並改成不套用樣式
  failedOverrides?: number      // 套用失敗的實例覆寫數
}

export type MainToUi =
  | { type: 'storage'; token: string; baseUrl: string }
  | { type: 'need-images'; captureId: string; imageIds: string[] }
  | { type: 'progress'; phase: Phase; done: number; total: number }
  | ({ type: 'result' } & RenderResult)
  | { type: 'error'; message: string }

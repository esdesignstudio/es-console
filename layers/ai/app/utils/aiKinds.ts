// es-ai 的功能代號（kind）→ 畫面上的名稱。不依賴 Nuxt，給 test/aiKinds.test.ts 直接測。
// 代號清單照 es-ai-service internal/api/calls.go 的 validKinds；新代號沒列到時直接顯示代號。
import type { AiUsageKind } from '../../shared/types'

const KINDS: Record<string, { group: string, step: string }> = {
  structure: { group: 'AI 上稿', step: '整理文件結構' },
  map: { group: 'AI 上稿', step: '對應頁面' },
  fill: { group: 'AI 上稿', step: '填入欄位' },
  review: { group: 'AI 上稿', step: '檢查' },
  upload_scope: { group: 'AI 上稿', step: '判斷範圍' },
  compose: { group: 'AI 上稿', step: '整理段落' },
  seo: { group: '編輯助手', step: 'SEO 建議' },
  alt: { group: '編輯助手', step: '圖片替代文字' },
  classify: { group: '編輯助手', step: '分類建議' },
  translate: { group: '編輯助手', step: '翻譯' },
  rewrite: { group: '編輯助手', step: '改寫' },
  find_interpret: { group: '找東西', step: '理解問題' },
  find_pick: { group: '找東西', step: '挑選結果' },
  find_guide: { group: '找東西', step: '回答操作問題' },
  find_edit: { group: '找東西', step: '改欄位' },
}

/** 功能群組（AI 上稿、編輯助手、找東西）；不認得的代號回「其他」 */
export function kindGroup(kind: string): string {
  return KINDS[kind]?.group ?? '其他'
}

/** 「群組・步驟」；不認得的代號原樣回傳 */
export function kindLabel(kind: string): string {
  const k = KINDS[kind]
  return k ? `${k.group}・${k.step}` : kind
}

/** 依群組加總（費用高到低），給每月用量表一眼看出錢花在哪 */
export function sumByGroup(kinds: AiUsageKind[] | undefined): { group: string, calls: number, cost_usd: number }[] {
  const m = new Map<string, { group: string, calls: number, cost_usd: number }>()
  for (const k of kinds ?? []) {
    const g = kindGroup(k.kind)
    const cur = m.get(g) ?? { group: g, calls: 0, cost_usd: 0 }
    cur.calls += k.calls
    cur.cost_usd += k.cost_usd
    m.set(g, cur)
  }
  return [...m.values()].sort((a, b) => b.cost_usd - a.cost_usd || (a.group < b.group ? -1 : 1))
}

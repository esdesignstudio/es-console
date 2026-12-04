// 解讀頁面裡的 JSON-LD 結構化資料。只做「偵測與摘要」，不做 schema.org 完整驗證
// （那等於重寫 Google 的 Rich Results Test，型別數百種，投報率太低）。

/** 單一 <script type="application/ld+json"> 區塊的摘要。 */
export interface JsonLdBlock {
  /** 這個區塊裡出現的 @type（含 @graph 內的節點）。 */
  types: string[]
  /** JSON 解析失敗的訊息；空字串代表解析成功。 */
  parseError: string
  /** 原始 JSON 文字（過長會截斷，見 MAX_RAW_CHARS）。 */
  raw: string
  /** raw 是否被截斷過。 */
  rawTruncated: boolean
}

export interface StructuredDataSummary {
  blocks: JsonLdBlock[]
  /** BreadcrumbList 的名稱序列，Google 會用它取代搜尋結果裡的網址路徑。 */
  breadcrumb: string[]
  /** 頁面實際有幾個區塊（blocks 可能因為上限而少於這個數）。 */
  totalBlocks: number
}

// 單頁最多保留幾個區塊、每個區塊 raw 最多留多少字元。
// 實測一般頁面 JSON-LD 只有 0.2–2KB，這兩個上限是防病態頁面把報告撐爆
// （報告會整包塞進 SSE，之後也會存進歷史記錄）。
const MAX_BLOCKS = 10
const MAX_RAW_CHARS = 8_000

export const EMPTY_STRUCTURED_DATA: StructuredDataSummary = {
  blocks: [],
  breadcrumb: [],
  totalBlocks: 0,
}

/** 把 @type 正規化成字串陣列（規格允許是字串或字串陣列）。 */
function typesOf(node: unknown): string[] {
  if (!node || typeof node !== 'object') return []
  const raw = (node as Record<string, unknown>)['@type']
  if (typeof raw === 'string') return [raw]
  if (Array.isArray(raw)) return raw.filter((t): t is string => typeof t === 'string')
  return []
}

/**
 * 攤平一個 JSON-LD 文件的頂層節點：可能是單一物件、陣列，或用 @graph 包起來的一組節點。
 * 三種寫法都合法，實務上都遇得到。
 */
function topLevelNodes(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed.flatMap(topLevelNodes)
  if (parsed && typeof parsed === 'object') {
    const graph = (parsed as Record<string, unknown>)['@graph']
    if (Array.isArray(graph)) return graph
    return [parsed]
  }
  return []
}

/** 從 BreadcrumbList 節點取出依 position 排序的名稱序列。 */
function breadcrumbNames(node: unknown): string[] {
  if (!node || typeof node !== 'object') return []
  const items = (node as Record<string, unknown>).itemListElement
  if (!Array.isArray(items)) return []

  const entries = items
    .map((item, index) => {
      if (!item || typeof item !== 'object') return null
      const rec = item as Record<string, unknown>
      // name 可能直接掛在 ListItem 上，也可能包在 item 物件裡——兩種都是常見寫法。
      const nested = rec.item
      const nestedName = nested && typeof nested === 'object'
        ? (nested as Record<string, unknown>).name
        : undefined
      const name = typeof rec.name === 'string'
        ? rec.name
        : typeof nestedName === 'string'
          ? nestedName
          : ''
      if (!name.trim()) return null
      const position = typeof rec.position === 'number' ? rec.position : index + 1
      return { name: name.trim(), position }
    })
    .filter((e): e is { name: string; position: number } => e !== null)

  entries.sort((a, b) => a.position - b.position)
  return entries.map((e) => e.name)
}

/**
 * 把抽出來的 JSON-LD 原始字串陣列整理成摘要。
 * 注意：來源是「未執行 JS 的原始 HTML」，所以用 GTM / client-side 注入的結構化資料
 * 這裡看不到——呈現時要講「原始 HTML 中偵測到」，不能斷言頁面沒有。
 */
export function summarizeJsonLd(rawBlocks: string[]): StructuredDataSummary {
  const blocks: JsonLdBlock[] = []
  let breadcrumb: string[] = []

  for (const rawBlock of rawBlocks.slice(0, MAX_BLOCKS)) {
    const truncated = rawBlock.length > MAX_RAW_CHARS
    const block: JsonLdBlock = {
      types: [],
      parseError: '',
      raw: truncated ? rawBlock.slice(0, MAX_RAW_CHARS) : rawBlock,
      rawTruncated: truncated,
    }

    try {
      const parsed = JSON.parse(rawBlock)
      const nodes = topLevelNodes(parsed)
      block.types = [...new Set(nodes.flatMap(typesOf))]

      if (!breadcrumb.length) {
        for (const node of nodes) {
          if (!typesOf(node).includes('BreadcrumbList')) continue
          const names = breadcrumbNames(node)
          if (names.length) { breadcrumb = names; break }
        }
      }
    } catch (e: any) {
      // 壞掉的 JSON-LD 會被 Google 整塊忽略，而站方通常毫無察覺——這個一定要標出來。
      block.parseError = e?.message || 'JSON 格式錯誤'
    }

    blocks.push(block)
  }

  return { blocks, breadcrumb, totalBlocks: rawBlocks.length }
}

// 上傳 HTML 的檔名分組：由檔名推出「頁面名稱 label」與「桌機 / 手機」。
// 純函式，SC server 與工具頁共用，不可 import 任何 Node / Nuxt 模組。

export type UploadKind = 'desktop' | 'mobile' | 'auto'
export interface UploadFileRef { fileName: string; index: number } // index = 原始上傳順序
export interface UploadGroup { label: string; files: { kind: UploadKind; file: UploadFileRef }[] }

// 用 Map：物件字面量會命中 constructor / toString 等原型成員
const EN_KEYWORDS = new Map<string, 'desktop' | 'mobile'>([
  ['desktop', 'desktop'], ['pc', 'desktop'], ['web', 'desktop'],
  ['mobile', 'mobile'], ['mb', 'mobile'], ['sp', 'mobile'], ['m', 'mobile'],
])
const ZH_KEYWORDS: [string, 'desktop' | 'mobile'][] = [
  ['桌機', 'desktop'], ['桌面', 'desktop'], ['電腦', 'desktop'],
  ['手機', 'mobile'], ['行動', 'mobile'],
]

const SEPARATORS = /([_\-. ()（）]+)/
const OPEN_BRACKETS = /[(（]/
const CLOSE_BRACKETS = /[)）]/
const EMPTY_BRACKETS = /[(（]\s*[)）]/g
const EDGE_JUNK = /^[_\-.\s]+|[_\-.\s]+$/g

export function classifyFileName(fileName: string): { label: string; kind: UploadKind } {
  const base = fileName.replace(/\.html?$/i, '')
  // split 帶捕獲群組：偶數位是片段、奇數位是分隔符
  const parts = base.split(SEPARATORS)
  let kind: UploadKind = 'auto'
  const removed = new Set<number>()

  for (let i = 0; i < parts.length; i += 2) {
    const seg = parts[i]!
    if (!seg) continue
    const en = EN_KEYWORDS.get(seg.toLowerCase())
    if (en) {
      if (kind === 'auto') kind = en
      parts[i] = ''
      removed.add(i)
      continue
    }
    const zh = ZH_KEYWORDS.find(([kw]) => seg.includes(kw))
    if (zh) {
      if (kind === 'auto') kind = zh[1]
      parts[i] = seg.replace(zh[0], '')
      if (!parts[i]) removed.add(i)
    }
  }

  // 中段片段被移除：丟掉它後面的分隔符，避免留下 `a__b`
  const orig = [...parts] // 相鄰的被移除片段要看原始分隔符，不能看已被清空的
  for (const i of removed) {
    const before = orig[i - 1]
    const after = orig[i + 1]
    if (before && after && !OPEN_BRACKETS.test(before.slice(-1)) && !CLOSE_BRACKETS.test(after[0]!)) parts[i + 1] = ''
  }

  let label = parts.join('')
  let prev: string
  do { prev = label; label = label.replace(EMPTY_BRACKETS, '') } while (label !== prev)
  label = label.replace(EDGE_JUNK, '')
  return { label: label || base, kind }
}

const other = (k: 'desktop' | 'mobile') => (k === 'desktop' ? 'mobile' : 'desktop')

export function groupUploads(fileNames: string[]): UploadGroup[] {
  const groups: UploadGroup[] = []
  const chains = new Map<string, UploadGroup[]>() // 基底 label → 該 label 的各組（含 (2)、(3)…）

  fileNames.forEach((fileName, index) => {
    const { label, kind } = classifyFileName(fileName)
    const file: UploadFileRef = { fileName, index }
    const chain = chains.get(label) ?? []
    chains.set(label, chain)

    for (const g of chain) {
      const only = g.files.length === 1 ? g.files[0]! : null
      if (kind === 'auto') {
        // 組內恰好一個有關鍵字的檔案、另一格空 → 補進去
        if (only && only.kind !== 'auto') { g.files.push({ kind: other(only.kind), file }); return }
        continue
      }
      if (g.files.some(f => f.kind === kind)) continue
      // 組內只有一個 auto 檔：它補另一格
      if (only && only.kind === 'auto') only.kind = other(kind)
      g.files.push({ kind, file })
      return
    }

    const g: UploadGroup = { label: chain.length ? `${label} (${chain.length + 1})` : label, files: [{ kind, file }] }
    chain.push(g)
    groups.push(g)
  })
  return groups
}

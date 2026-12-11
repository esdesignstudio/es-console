// 臘腸狗 schema 改動的純函式：套用變更、只增不減檢查、摘要、meta 與 taxonomy 重建。
// 不做任何 I/O。形狀細節見 ~/.claude/skills/dcsn-cms-upload/schema-fields.md。
import { randomBytes } from 'node:crypto'

export type NewField = { key: string, type: string, label: string, [k: string]: unknown }

export type SchemaChange =
  | { op: 'addField', location: 'article' | 'aside', blockKey: string, field: NewField }
  | { op: 'addBlock', location: 'article' | 'aside', block: { key: string, title?: string, label?: unknown, fields: NewField[] } }
  | { op: 'reorder', location: 'article' | 'aside' | 'blocks', blockKey?: string, order: string[] }

/** 改頁面名稱（meta.name），不動 schema 本身；由 schemaPlans 處理，不進 applyChanges。 */
export type RenameChange = { op: 'rename', name: Record<string, string> }

/** getcontentlist 裡單一 type 的項目（只取 meta 重建會用到的欄位）。 */
export type ContentListEntry = { id: string, name: unknown, icon?: unknown, display_fields?: unknown, [k: string]: unknown }

export type SchemaShape = 'single-array' | 'collection-dict' | 'collection-array'
type Obj = Record<string, any>
type Loc = 'article' | 'aside'

export type ApplyOptions = {
  /** 陣列形狀無法從結構分辨 single 與 collection；呼叫端知道時帶入（目前兩者新增欄位的補值相同）。只影響形狀標籤，不可用來決定 POST 的 {type}。 */
  kind?: 'single' | 'collection'
  /** 產生 8 碼隨機字串；測試可注入固定值。 */
  genId?: () => string
}

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const clone = <T>(v: T): T => structuredClone(v)
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
const defaultGenId = () => randomBytes(4).toString('hex')
const keysOf = (list: unknown): string[] => (Array.isArray(list) ? list : []).map(x => String(isObj(x) ? x.key : ''))

/**
 * 判斷 schema 形狀。陣列形狀無法從結構分辨 single 與 collection，傳 kind='collection' 才會回 collection-array。
 * 注意：這個形狀標籤不能拿來決定 POST 的 {type}（single／collection），{type} 一律用呼叫端的參數。
 */
export function detectShape(schema: unknown, kind?: 'single' | 'collection'): SchemaShape {
  if (isObj(schema)) {
    const { article, aside, blocks } = schema
    if (Array.isArray(article) && Array.isArray(aside) && Array.isArray(blocks)) return kind === 'collection' ? 'collection-array' : 'single-array'
    if (isObj(article) && Array.isArray(article.blocks) && isObj(aside) && Array.isArray(aside.blocks)) return 'collection-dict'
  }
  throw new Error('無法辨識 schema 形狀：需要 article／aside／blocks 都是陣列，或 article／aside 都是 {blocks:[…]}')
}

/** 取某位置的區塊陣列；dict 形狀回 article.blocks／aside.blocks。 */
function listOf(schema: Obj, shape: SchemaShape, loc: Loc): Obj[] {
  return shape === 'collection-dict' ? schema[loc].blocks : schema[loc]
}

/** 頂層 blocks[] 中對應的區塊：優先 key 與 location 都符合，其次只有一個同 key 者。 */
function topBlock(schema: Obj, key: string, loc: Loc): Obj | undefined {
  const cands = (schema.blocks as Obj[]).filter(b => isObj(b) && b.key === key)
  const only = cands[0]
  return cands.find(b => b.location === loc) ?? (cands.length === 1 && only && !only.location ? only : undefined)
}

function checkNew(f: unknown, where: string): string | null {
  if (!isObj(f)) return `${where}：欄位必須是物件`
  for (const k of ['key', 'type', 'label'] as const) {
    if (typeof f[k] !== 'string' || !f[k]) return `${where}：欄位缺少 ${k}（必須是非空字串）`
  }
  if (/\s/.test(f.key)) return `${where}：欄位 key「${f.key}」不可含空白`
  return null
}

function newField(shape: SchemaShape, f: NewField, gen: () => string): Obj {
  if (shape === 'collection-dict') return { column: 12, value: '', ...clone(f) }
  return { flexible: [], helper: '', placeholder: '', validation: {}, value: '', ...clone(f), id: `field-${gen()}` }
}

/** 套用變更到深拷貝上；任何一項有誤就回傳全部錯誤，不回傳半成品。 */
export function applyChanges(schema: unknown, changes: SchemaChange[], opts: ApplyOptions = {}): { after: unknown } | { errors: string[] } {
  let shape: SchemaShape
  try {
    shape = detectShape(schema, opts.kind)
  } catch (e) {
    return { errors: [(e as Error).message] }
  }
  const gen = opts.genId ?? defaultGenId
  const after = clone(schema) as Obj
  const arrayShape = shape !== 'collection-dict'
  const errors: string[] = []

  changes.forEach((c, i) => {
    const tag = `第 ${i + 1} 項變更（${c.op}）`
    const err = (m: string) => errors.push(`${tag}：${m}`)
    if (c.op === 'addField') {
      const bad = checkNew(c.field, `${tag}`)
      if (bad) return void errors.push(bad)
      const block = listOf(after, shape, c.location).find(b => b.key === c.blockKey)
      if (!block) return err(`${c.location} 找不到區塊「${c.blockKey}」`)
      if ((block.fields as Obj[]).some(f => f.key === c.field.key)) return err(`${c.location} 的區塊「${c.blockKey}」已經有欄位 key「${c.field.key}」`)
      const top = arrayShape ? topBlock(after, c.blockKey, c.location) : undefined
      if (arrayShape && !top) return err(`頂層 blocks[] 找不到 ${c.location} 的區塊「${c.blockKey}」，後台不會顯示新欄位`)
      if (top && (top.fields as Obj[]).some(f => f.key === c.field.key)) return err(`頂層 blocks[] 的區塊「${c.blockKey}」已經有欄位 key「${c.field.key}」`)
      const nf = newField(shape, c.field, gen)
      block.fields.push(nf)
      if (top) top.fields.push(clone(nf))
    } else if (c.op === 'addBlock') {
      const b = c.block
      if (!isObj(b) || typeof b.key !== 'string' || !b.key || /\s/.test(b.key)) return err('區塊 key 必須是不含空白的非空字串')
      if (!Array.isArray(b.fields)) return err(`區塊「${b.key}」缺少 fields 陣列`)
      if (listOf(after, shape, c.location).some(x => x.key === b.key)) return err(`${c.location} 已經有區塊 key「${b.key}」`)
      const other: Loc = c.location === 'article' ? 'aside' : 'article'
      if (listOf(after, shape, other).some(x => x.key === b.key)) return err(`${other} 已經有區塊 key「${b.key}」，同一頁的區塊 key 不能重複`)
      if (arrayShape && (after.blocks as Obj[]).some(x => x.key === b.key)) return err(`頂層 blocks[] 已經有區塊 key「${b.key}」（不分 location），不能重複`)
      const seen = new Set<string>()
      for (const f of b.fields) {
        const bad = checkNew(f, `${tag}，區塊「${b.key}」`)
        if (bad) return void errors.push(bad)
        if (seen.has(f.key)) return err(`區塊「${b.key}」的欄位 key「${f.key}」重複`)
        seen.add(f.key)
      }
      const fields = b.fields.map(f => newField(shape, f, gen))
      if (!arrayShape) {
        after[c.location].blocks.push({ key: b.key, fields })
      } else {
        const nb: Obj = { devShow: false, id: `block-${gen()}`, key: b.key, title: b.title ?? b.key, ...(b.label === undefined ? {} : { label: clone(b.label) }), fields }
        after[c.location].push(nb)
        after.blocks.push({ ...clone(nb), location: c.location })
      }
    } else if (c.op === 'reorder') {
      reorder(after, shape, c, err)
    } else {
      err(`不支援的操作「${String((c as Obj).op)}」`)
    }
  })

  return errors.length ? { errors } : { after }
}

function isPermutation(order: string[], keys: string[]): boolean {
  return Array.isArray(order) && order.length === keys.length && new Set(order).size === order.length && order.every(k => keys.includes(k))
}

/** 依 order 重排 list，回傳新陣列；找不到的 key 用不到（呼叫前已驗證排列）。 */
const sortBy = (list: Obj[], order: string[]) => order.map(k => list.find(x => x.key === k)!)

function reorder(after: Obj, shape: SchemaShape, c: Extract<SchemaChange, { op: 'reorder' }>, err: (m: string) => void) {
  const arrayShape = shape !== 'collection-dict'
  const fail = (what: string, keys: string[]) => err(`${what}的 order 必須剛好是現有 key 的一個排列（現有：${keys.join('、') || '（空）'}；收到：${(c.order ?? []).join('、') || '（空）'}）`)

  if (c.location === 'blocks') {
    if (!arrayShape) return err('collection 的 {blocks} dict 形狀沒有頂層 blocks，不能用 location=blocks 重排')
    if (c.blockKey) return err('location=blocks 是重排頂層 blocks[]，不能帶 blockKey')
    const keys = keysOf(after.blocks)
    if (new Set(keys).size !== keys.length) return err('頂層 blocks[] 有重複的 key，無法用 key 重排')
    if (!isPermutation(c.order, keys)) return fail('頂層 blocks[] ', keys)
    after.blocks = sortBy(after.blocks, c.order)
    return
  }

  const list = listOf(after, shape, c.location)
  if (!c.blockKey) {
    const keys = keysOf(list)
    if (!isPermutation(c.order, keys)) return fail(`${c.location} 的區塊`, keys)
    const sorted = sortBy(list, c.order)
    list.splice(0, list.length, ...sorted)
    if (arrayShape) {
      // 頂層 blocks[] 同位置的區塊，沿用它們原本占的位置，只換順序。
      const slots: number[] = []
      after.blocks.forEach((b: Obj, i: number) => { if (c.order.includes(b.key) && (b.location === c.location || !b.location)) slots.push(i) })
      if (slots.length === c.order.length) {
        const tops = c.order.map(k => after.blocks[slots.find(i => after.blocks[i].key === k)!])
        slots.forEach((slot, n) => { after.blocks[slot] = tops[n] })
      }
    }
    return
  }

  const block = list.find(b => b.key === c.blockKey)
  if (!block) return err(`${c.location} 找不到區塊「${c.blockKey}」`)
  const keys = keysOf(block.fields)
  if (!isPermutation(c.order, keys)) return fail(`${c.location} 區塊「${c.blockKey}」的欄位`, keys)
  block.fields = sortBy(block.fields, c.order)
  if (arrayShape) {
    const top = topBlock(after, c.blockKey, c.location)
    if (top) top.fields = sortBy(top.fields, c.order)
  }
}

// ---- 只增不減檢查 ----

type Walked = { label: string, blocks: Obj[] }
function listsOf(schema: Obj, shape: SchemaShape): Walked[] {
  if (shape === 'collection-dict') return [{ label: 'article', blocks: schema.article.blocks }, { label: 'aside', blocks: schema.aside.blocks }]
  return [{ label: 'article', blocks: schema.article }, { label: 'aside', blocks: schema.aside }, { label: '頂層 blocks', blocks: schema.blocks }]
}

/**
 * flexible[] 的巢狀區塊配對：有 id 的先用 id 配；剩下的在同 key（含都沒有 key）的實例之間照出現順序一一配對。
 * 同 key 的實例很可能重複出現，所以不能只用 key 找第一個。沒配到的前項視為不見了（實例數減少）。
 */
function compareFlexible(bflex: unknown, aflex: unknown, where: string, out: string[]) {
  const all = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  const bn = all(bflex).filter(isObj)
  const an = all(aflex).filter(isObj)
  if (all(aflex).length - an.length < all(bflex).length - bn.length) out.push(`${where}的 flexible 裡有項目被刪掉了`)
  const taken = new Set<number>()
  const pair = new Map<Obj, Obj>()
  for (const nb of bn) {
    if (nb.id === undefined) continue
    const i = an.findIndex((x, n) => !taken.has(n) && x.id === nb.id)
    if (i >= 0) { taken.add(i); pair.set(nb, an[i]!) }
  }
  for (const nb of bn) {
    if (pair.has(nb)) continue
    const i = an.findIndex((x, n) => !taken.has(n) && x.key === nb.key)
    if (i >= 0) { taken.add(i); pair.set(nb, an[i]!) }
  }
  const seen = new Map<unknown, number>()
  for (const nb of bn) {
    const n = (seen.get(nb.key) ?? 0) + 1
    seen.set(nb.key, n)
    const nwhere = `${where}的巢狀區塊「${nb.key ?? '（無 key）'}」第 ${n} 個`
    const na = pair.get(nb)
    if (!na) { out.push(`${nwhere}不見了`); continue }
    if (nb.id !== undefined && na.id !== nb.id) out.push(`${nwhere}的 id 被改了（${nb.id} → ${na.id}）`)
    if (na.key !== nb.key) out.push(`${nwhere}的 key 被改了（${nb.key ?? '（無）'} → ${na.key ?? '（無）'}）`)
    if (Array.isArray(nb.fields)) compareFields(nb.fields, na.fields, nwhere, out)
  }  // 每個 key 的實例數不能減少（id 配上但 key 被改掉也算減少）。
  const count = (list: Obj[]) => {
    const m = new Map<unknown, number>()
    for (const x of list) m.set(x.key, (m.get(x.key) ?? 0) + 1)
    return m
  }
  const ca = count(an)
  for (const [key, n] of count(bn)) {
    const m = ca.get(key) ?? 0
    if (m < n) out.push(`${where}的巢狀區塊「${String(key ?? '（無 key）')}」實例數減少了（${n} → ${m}）`)
  }
}

/** 欄位比對：key 都在、數量不減、type／validation／id 不變；遞迴比對 flexible[] 裡帶 fields 的巢狀區塊。 */
function compareFields(bfields: unknown, afields: unknown, where: string, out: string[]) {
  const bf: Obj[] = Array.isArray(bfields) ? bfields : []
  const af: Obj[] = Array.isArray(afields) ? afields : []
  if (af.length < bf.length) out.push(`${where}的欄位數減少了（${bf.length} → ${af.length}）`)
  for (const f of bf) {
    const g = af.find(x => x.key === f.key)
    if (!g) { out.push(`${where}的欄位「${f.key}」不見了`); continue }
    if (g.type !== f.type) out.push(`${where}的欄位「${f.key}」type 被改了（${f.type} → ${g.type}）`)
    if (!sameJson(f.validation, g.validation)) out.push(`${where}的欄位「${f.key}」validation 被改了`)
    if (f.id !== undefined && g.id !== f.id) out.push(`${where}的欄位「${f.key}」id 被改了（${f.id} → ${g.id}）`)
    compareFlexible(f.flexible, g.flexible, `${where}的欄位「${f.key}」`, out)
  }
}

/** 回傳違反「只增不減」的說明；空陣列表示通過。 */
export function validateAddOnly(before: unknown, after: unknown): string[] {
  let sb: SchemaShape
  let sa: SchemaShape
  try {
    sb = detectShape(before)
    sa = detectShape(after)
  } catch (e) {
    return [`schema 形狀無法辨識：${(e as Error).message}`]
  }
  if (sb !== sa) return [`形狀改變了：原本是 ${sb}，現在是 ${sa}`]
  const out: string[] = []
  const la = listsOf(after as Obj, sa)
  listsOf(before as Obj, sb).forEach((lb, li) => {
    const aBlocks = la[li]!.blocks
    for (const b of lb.blocks) {
      const where = `${lb.label} 區塊「${b.key}」`
      const same = aBlocks.filter(x => x.key === b.key)
      // 前後都有 location 時必須相同，不退回其他同 key 區塊，才抓得到 location 被改。
      const a = b.location ? same.find(x => x.location === b.location) : same[0]
      if (!a) {
        out.push(same.length && b.location ? `${where}的 location 被改了（${b.location} → ${same[0]!.location ?? '（無）'}）` : `${where}不見了`)
        continue
      }
      if (b.id !== undefined && a.id !== b.id) out.push(`${where}的 id 被改了（${b.id} → ${a.id}）`)
      compareFields(b.fields, a.fields, where, out)
    }
  })
  if (sa !== 'collection-dict') {
    const beforeTop: Obj[] = (before as Obj).blocks
    for (const b of (after as Obj).blocks as Obj[]) {
      if (b.location === 'article' || b.location === 'aside') continue
      // 放寬（controller 已裁定保留）：原本就沒有 location 的舊區塊豁免。那是既有資料的問題，不是這次改動造成的；
      // 若連它也擋，既有資料不合規的 schema 就永遠無法通過檢查。只擋這次新增，或原本有 location 卻被弄丟的區塊。
      if (beforeTop.some(x => x.key === b.key && !x.location)) continue
      out.push(`頂層 blocks 區塊「${b.key}」缺少 location（必須是 article 或 aside）`)
    }
  }
  return out
}

// ---- 摘要 ----

export type ChangeSummary = {
  addedKeys: string[]
  blockFieldCounts: { location: string, blockKey: string, before: number, after: number }[]
  reorders: { location: string, blockKey?: string, before: string[], after: string[] }[]
}

/** 給 PM 看的差異摘要。addedKeys 格式：`article.hero`（區塊）、`article.hero.subtitle`（欄位）。 */
export function summarizeChanges(before: unknown, after: unknown): ChangeSummary {
  const sb = detectShape(before)
  const sa = detectShape(after)
  const bl = listsOf(before as Obj, sb)
  const al = listsOf(after as Obj, sa)
  const sum: ChangeSummary = { addedKeys: [], blockFieldCounts: [], reorders: [] }
  const countOf = (b?: Obj) => (b && Array.isArray(b.fields) ? b.fields.length : 0)

  const noteOrder = (location: string, blockKey: string | undefined, b: string[], a: string[]) => {
    // 新增的 key 附在尾端不算重排，只比較兩邊都有的 key。
    const kept = a.filter(k => b.includes(k))
    if (!sameJson(b.filter(k => kept.includes(k)), kept)) sum.reorders.push({ location, ...(blockKey ? { blockKey } : {}), before: b, after: kept })
  }

  // article／aside 一定有；陣列形狀的頂層 blocks 只比順序。
  for (let li = 0; li < 2; li++) {
    const loc = li === 0 ? 'article' : 'aside'
    const bb = bl[li]!.blocks
    const ab = al[li]!.blocks
    for (const a of ab) {
      const b = bb.find(x => x.key === a.key)
      if (!b) sum.addedKeys.push(`${loc}.${a.key}`)
      const bKeys = keysOf(b?.fields)
      for (const k of keysOf(a.fields)) if (!bKeys.includes(k)) sum.addedKeys.push(`${loc}.${a.key}.${k}`)
      sum.blockFieldCounts.push({ location: loc, blockKey: a.key, before: countOf(b), after: countOf(a) })
      if (b) noteOrder(loc, a.key, keysOf(b.fields), keysOf(a.fields))
    }
    noteOrder(loc, undefined, keysOf(bb), keysOf(ab))
  }
  if (sb !== 'collection-dict' && sa !== 'collection-dict') noteOrder('blocks', undefined, keysOf(bl[2]!.blocks), keysOf(al[2]!.blocks))
  return sum
}

// ---- meta 與 taxonomy ----

/** 用 getcontentlist 的項目重建 POST 要帶的 meta，名稱、icon、display_fields 都原樣帶回（側欄顯示的就是 meta.name）。 */
export function rebuildMeta(entry: ContentListEntry): { id: string, name: unknown, icon: unknown, display_fields: unknown } {
  return {
    id: entry.id,
    name: clone(entry.name),
    icon: clone(entry.icon),
    display_fields: clone(entry.display_fields),
  }
}

/** 複製既有 taxonomy 定義，只改 post_meta 的 id／name 與 max_selectable、layer 的 value。 */
export function cloneTaxonomy(sourceInner: unknown, o: { categoryId: string, name: unknown, maxSelectable: number | string, layer: number | string }): unknown {
  const out = clone(sourceInner)
  const hit = { id: false, name: false, max_selectable: false, layer: false }
  const setVal = (f: Obj, v: unknown, k: keyof typeof hit) => { f.value = v; hit[k] = true }
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (!isObj(node)) return
    if (node.key === 'post_meta' && Array.isArray(node.fields)) {
      for (const f of node.fields as Obj[]) {
        if (f.key === 'id') setVal(f, o.categoryId, 'id')
        else if (f.key === 'name') setVal(f, clone(o.name), 'name')
      }
    }
    if (node.key === 'max_selectable' && 'value' in node) setVal(node, String(o.maxSelectable), 'max_selectable')
    else if (node.key === 'layer' && 'value' in node) setVal(node, String(o.layer), 'layer')
    for (const v of Object.values(node)) walk(v)
  }
  walk(out)
  const miss = Object.entries(hit).filter(([, v]) => !v).map(([k]) => k)
  if (miss.length) throw new Error(`來源 taxonomy 定義的 aside 裡找不到 post_meta／max_selectable／layer 的欄位：${miss.join('、')}，無法複製`)
  return out
}

/** 註冊 taxonomy 用的 meta（related 是綁定的 collection id）。 */
export function taxonomyMeta(o: { categoryId: string, name: unknown, related: string[] }) {
  return { id: o.categoryId, name: o.name, related: [...o.related], icon: '', display_fields: [] as unknown[] }
}

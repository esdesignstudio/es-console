// 內容寫入的純邏輯：草稿守門（指紋）、快照、分類區塊、collection 寫入 body、slug、站台鎖。
// Nitro 會自動匯入這裡的匯出（server/utils 頂層），名稱要避開核心與其他 layer 已有的名稱。
import { createError } from 'h3'
import type { AuditInput } from '../../../../server/utils/audit'
import type { SnapshotListItem, SnapshotListPage, SnapshotRestoreDiff } from '../../shared/types'
import type { DcsnDeps } from './deps'
import { DcsnHttpError, type DcsnResponse } from './http'
import { ToolError, assertCmsOk, cmsCall, toolError } from './mcp/context'
import { stableHash } from './secret'
import { DcsnSession, getDcsnSession } from './session'
import { assertDcsnAuditReady, siteCredentials } from './sites'

export interface DraftKey {
  siteId: string
  kind: 'single' | 'collection'
  id: string
  itemId?: string
  lang: string
}

export interface DraftMarkDoc {
  id: string
  siteId: string
  kind: DraftKey['kind']
  contentId: string
  itemId: string
  lang: string
  version: number
  hash: string
  sub: string
  updatedAt: Date
}

/** 草稿標記儲存層：正式用 mongoose（deps.ts），測試用記憶體（test/dcsn/memRepo.ts）。每個 key 只有一筆。 */
export interface DraftMarkRepo {
  find(key: DraftKey): Promise<DraftMarkDoc | null>
  upsert(key: DraftKey, value: { version: number, hash: string, sub: string }): Promise<void>
  remove(key: DraftKey): Promise<void>
}

export type SnapshotAction = 'write' | 'publish' | 'create'

export interface SnapshotDoc {
  id: string
  siteId: string
  kind: DraftKey['kind']
  contentId: string
  itemId: string
  lang: string
  action: SnapshotAction
  before: unknown
  actor: { sub: string, name: string }
  afterVersion: number | null
  /** 被還原過就有值（console 上的還原）。 */
  restoredAt: Date | null
  restoredBy: { sub: string, name: string } | null
  createdAt: Date
}

export type SnapshotInsert = Omit<SnapshotDoc, 'id' | 'createdAt' | 'afterVersion' | 'restoredAt' | 'restoredBy'>
/** 清單用：不含 before（內容全文）。 */
export type SnapshotSummary = Omit<SnapshotDoc, 'before'>

/** 快照儲存層。 */
export interface SnapshotRepo {
  insert(doc: SnapshotInsert): Promise<SnapshotDoc>
  setAfterVersion(id: string, version: number): Promise<void>
  findById(id: string): Promise<SnapshotDoc | null>
  /** 新到舊；skip／limit 分頁；不含 before。 */
  list(o: { siteId?: string, skip: number, limit: number }): Promise<SnapshotSummary[]>
  markRestored(id: string, by: { sub: string, name: string }, at: Date): Promise<void>
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

// ---- 草稿守門 ----

/** 後台 GET 回應裡草稿的指紋；沒有草稿回 null。 */
export function draftFingerprint(getResponse: unknown): { version: number, hash: string } | null {
  if (!isObj(getResponse)) return null
  const draft = getResponse.draft
  if (draft === null || draft === undefined) return null
  return { version: Number(getResponse.version ?? 0), hash: stableHash(draft) }
}

/**
 * none：沒有草稿。own：有 mark，指紋與寫入者都相同（同一位 PM 剛寫的）。
 * foreign：其他有草稿的情況（別人在後台改過、別的 PM 寫的、console 沒記錄的）。
 */
export async function checkDraft(marks: DraftMarkRepo, key: DraftKey, getResponse: unknown, sub: string): Promise<'none' | 'own' | 'foreign'> {
  const fp = draftFingerprint(getResponse)
  if (!fp) return 'none'
  const mark = await marks.find(key)
  return mark && mark.sub === sub && mark.version === fp.version && mark.hash === fp.hash ? 'own' : 'foreign'
}

/** 寫入後記下草稿指紋；寫入後已沒有草稿就清掉 mark。 */
export async function recordDraftMark(marks: DraftMarkRepo, key: DraftKey, getResponseAfterWrite: unknown, sub: string): Promise<void> {
  const fp = draftFingerprint(getResponseAfterWrite)
  if (!fp) return marks.remove(key)
  await marks.upsert(key, { ...fp, sub })
}

// ---- 快照 ----

export async function snapshotBefore(
  snapshots: SnapshotRepo,
  input: { key: DraftKey, action: SnapshotAction, before: unknown | null, actor: { sub: string, name: string } },
): Promise<string> {
  const { key } = input
  const doc = await snapshots.insert({
    siteId: key.siteId, kind: key.kind, contentId: key.id, itemId: key.itemId ?? '', lang: key.lang,
    action: input.action, before: input.before ?? null, actor: { sub: input.actor.sub, name: input.actor.name },
  })
  return doc.id
}

export async function setSnapshotAfterVersion(snapshots: SnapshotRepo, snapshotId: string, version: number): Promise<void> {
  await snapshots.setAfterVersion(snapshotId, version)
}

// ---- 分類區塊 ----

const CATEGORY_PREFIX = 'category_'

/** 簡寫：{ category_<id>: { selected: [...] } }（後台 GET 回來的樣子）；完整區塊有 fields，不算簡寫。 */
function isShorthand(v: unknown): v is { selected: unknown[] } {
  return isObj(v) && Array.isArray(v.selected) && !Array.isArray(v.fields)
}

// 完整區塊格式：endpoints.md「Category 欄位 — 一定要用完整 block 格式」
function fullBlock(categoryId: string, selected: unknown[], collection: string) {
  return {
    key: `${CATEGORY_PREFIX}${categoryId}`,
    categoryId,
    title: {},
    devShow: false,
    fields: [{ key: 'selected', type: 'category', value: selected, categoryId, collectionType: collection, label: '' }],
  }
}

/**
 * 後台寫入時會丟掉分類簡寫（HTTP 200 但分類不存），所以寫入前一律換成完整區塊。
 * 陣列：元素若是簡寫就換成完整區塊（一個元素可含多個分類鍵）。物件（dict）：同鍵換成完整區塊。已是完整區塊的不動；不改動輸入。
 */
export function toFullCategoryBlocks(aside: unknown, collection: string): unknown {
  const convert = (k: string, v: unknown) => fullBlock(k.slice(CATEGORY_PREFIX.length), (v as { selected: unknown[] }).selected, collection)
  const isCat = (k: string, v: unknown) => k.startsWith(CATEGORY_PREFIX) && k.length > CATEGORY_PREFIX.length && isShorthand(v)
  if (Array.isArray(aside)) {
    return aside.flatMap((el) => {
      if (!isObj(el)) return [el]
      const entries = Object.entries(el)
      if (!entries.some(([k, v]) => isCat(k, v))) return [el]
      const rest = Object.fromEntries(entries.filter(([k, v]) => !isCat(k, v)))
      return [
        ...(Object.keys(rest).length ? [rest] : []),
        ...entries.filter(([k, v]) => isCat(k, v)).map(([k, v]) => convert(k, v)),
      ]
    })
  }
  if (isObj(aside)) {
    return Object.fromEntries(Object.entries(aside).map(([k, v]) => [k, isCat(k, v) ? convert(k, v) : v]))
  }
  return aside
}

// ---- 欄位簡寫（2026-12-15 SIT：AI 常送 { default: { title, slug } }，後台只收區塊陣列）----

/**
 * 簡寫：{ <區塊 key>: { <欄位 key>: 值 } }。分類簡寫 { category_<id>: { selected } } 也可以混在裡面。
 * 完整格式（區塊陣列、{ blocks: [...] }、或值裡帶 fields 的區塊）都不算簡寫。
 */
export function isSimpleSection(v: unknown): v is Record<string, Record<string, unknown>> {
  if (!isObj(v) || Array.isArray(v.blocks)) return false
  const values = Object.values(v)
  // {} 也算：什麼都不改，沿用 base
  return values.every(x => isObj(x) && !Array.isArray(x.fields))
}

const blockKeyOf = (b: unknown): string | null => {
  if (!isObj(b)) return null
  if (typeof b.key === 'string') return b.key
  // 後台 GET 回來的分類簡寫元素：{ category_<id>: { selected } }
  const cat = Object.keys(b).find(k => k.startsWith(CATEGORY_PREFIX))
  return cat ?? null
}

/**
 * 把簡寫照 base（schema 或這一筆現在的內容）的區塊陣列展開：沒提到的區塊與欄位保留 base 的值。
 * base 沒有的區塊或欄位直接丟錯，不悄悄丟掉 AI 想寫的內容。分類簡寫換掉 base 裡同 key 的分類區塊，之後再由 toFullCategoryBlocks 轉成完整區塊。
 */
export function expandSimpleSection(simple: Record<string, Record<string, unknown>>, base: unknown, where: 'article' | 'aside'): unknown[] {
  const baseBlocks = (Array.isArray(base) ? base : isObj(base) && Array.isArray(base.blocks) ? base.blocks : []).map(b => structuredClone(b))
  const known = baseBlocks.map(blockKeyOf).filter((k): k is string => !!k && !k.startsWith(CATEGORY_PREFIX))
  const out: unknown[] = []
  const used = new Set<string>()
  for (const b of baseBlocks) {
    const key = blockKeyOf(b)
    if (key && key.startsWith(CATEGORY_PREFIX) && key in simple) continue // 分類由簡寫取代
    if (key && isObj(b) && Array.isArray(b.fields) && key in simple) {
      used.add(key)
      const want = simple[key]!
      const fieldKeys = b.fields.filter(isObj).map(f => String(f.key))
      const unknownFields = Object.keys(want).filter(k => !fieldKeys.includes(k))
      if (unknownFields.length) throw new ToolError(`${where} 的「${key}」區塊沒有欄位：${unknownFields.join('、')}。這個區塊的欄位有：${fieldKeys.join('、') || '（無）'}。`)
      for (const f of b.fields) if (isObj(f) && String(f.key) in want) f.value = want[String(f.key)]
    }
    out.push(b)
  }
  for (const [k, v] of Object.entries(simple)) {
    if (used.has(k)) continue
    if (k.startsWith(CATEGORY_PREFIX) && isShorthand(v)) { out.push({ [k]: v }); continue }
    throw new ToolError(`${where} 沒有「${k}」區塊。可以用的區塊有：${known.join('、') || '（無）'}；分類寫成 category_<分類id>: { selected: [...] }。`)
  }
  return out
}

// ---- 寫入 body ----

export type RelationMode = 'translation_id' | 'language_relation'

/**
 * 寫既有內容的 body（single、collection 共用，endpoints.md 的 POST body 形狀）。
 *  - translation_id：新版後台，帶 GET 的 translation_id，不能帶 language_relation（會 400）。
 *  - language_relation：舊版後台，GET 回來是 null 要補成 {}（否則 400 "is not a map"）。
 */
export function prepareCollectionBody(
  getResponse: unknown,
  content: { article: unknown, aside: unknown, blocks?: unknown },
  mode: RelationMode,
  lang?: string,
): Record<string, unknown> {
  const get = isObj(getResponse) ? getResponse : {}
  const body: Record<string, unknown> = {
    article: content.article,
    aside: content.aside,
    ...(content.blocks !== undefined ? { blocks: content.blocks } : {}),
    language: String(get.language ?? lang ?? ''),
    visible: get.visible ?? true,
    version: get.version,
  }
  if (mode === 'translation_id') body.translation_id = get.translation_id
  else body.language_relation = get.language_relation ?? {}
  return body
}

/**
 * 單頁（single）的寫入 body：endpoints.md「Single page 寫入流程」的 POST body 範例帶 language_relation 與 visible。
 * single 的 GET 沒有頂層 translation_id，看不出新舊版，所以不做模式偵測、不補 {}、不加 translation_id：
 * GET 的 language_relation 是 map 就原樣帶回（避免舊版清空語系關聯），null 或缺欄位就不帶。
 * visible 沿用 GET 的值，沒有就照 docs 範例帶 true（prepareCollectionBody 已處理）。
 */
export function prepareSingleBody(getResponse: unknown, content: { article: unknown, aside: unknown, blocks?: unknown }, lang?: string): Record<string, unknown> {
  const { translation_id: _t, language_relation: _l, ...body } = prepareCollectionBody(getResponse, content, 'translation_id', lang)
  const lr = isObj(getResponse) ? getResponse.language_relation : undefined
  return isObj(lr) ? { ...body, language_relation: lr } : body
}

const relationModes = new Map<string, RelationMode>()
const OTHER: Record<RelationMode, RelationMode> = { translation_id: 'language_relation', language_relation: 'translation_id' }

/** 測試用：清掉某站記住的模式。 */
export function forgetRelationMode(siteId: string): void {
  relationModes.delete(siteId)
}

/** 依 GET 回應判斷版本模式：有頂層 translation_id（endpoints.md「新版 dcsn 已改用 translation_id」）就是新版，沒有就是舊版。 */
export function relationModeHint(getResponse: unknown): RelationMode {
  const t = isObj(getResponse) ? getResponse.translation_id : undefined
  return typeof t === 'string' && t ? 'translation_id' : 'language_relation'
}

/**
 * 判斷這站用哪種版本模式並送出：先用記住的模式；沒有就用 GET 回應的提示（hint），再沒有才用 translation_id。
 * 回 400 且訊息含 language_relation 時換另一種再送一次（第二道防線），成功才記在記憶體（每站一份，重啟後重新判斷）。
 * 只記「被 400 糾正後學到的」模式；第一次就成功的不記，避免 single 或 review 這類不一定會擋的呼叫把整站誤記。
 */
export async function detectRelationMode<T extends { status: number, text: string }>(
  siteId: string,
  send: (mode: RelationMode) => Promise<T>,
  hint?: RelationMode,
): Promise<{ res: T, mode: RelationMode }> {
  const first = relationModes.get(siteId) ?? hint ?? 'translation_id'
  const res = await send(first)
  if (res.status !== 400 || !res.text.includes('language_relation')) return { res, mode: first }
  const second = OTHER[first]
  const res2 = await send(second)
  if (res2.status >= 200 && res2.status < 300) relationModes.set(siteId, second)
  return { res: res2, mode: second }
}

// ---- slug 與站台鎖 ----

export function uniqueSlug(existing: Set<string>, wanted: string): string {
  if (!existing.has(wanted)) return wanted
  for (let n = 2; ; n++) {
    const s = `${wanted}-${n}`
    if (!existing.has(s)) return s
  }
}

const lockTails = new Map<string, Promise<void>>()

/** 同一站的 collection 新增依序執行（單一 console 實例的記憶體鎖；不跨程序）。前一個失敗不影響後面。 */
export async function withSiteLock<T>(siteId: string, fn: () => Promise<T>): Promise<T> {
  const prev = lockTails.get(siteId) ?? Promise.resolve()
  let release!: () => void
  const mine = new Promise<void>((r) => { release = r })
  const tail = prev.then(() => mine)
  lockTails.set(siteId, tail)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (lockTails.get(siteId) === tail) lockTails.delete(siteId)
  }
}

// ---- 寫入流程（MCP 寫入工具與 console 還原共用）----

export interface ContentTarget {
  siteId: string
  siteKey: string
  session: DcsnSession
  kind: 'single' | 'collection'
  id: string
  itemId?: string
  lang: string
}

export interface ContentBody { article: unknown, aside: unknown, blocks?: unknown }

const enc = encodeURIComponent

export const dcsnKeyOf = (t: ContentTarget): DraftKey => ({ siteId: t.siteId, kind: t.kind, id: t.id, ...(t.itemId ? { itemId: t.itemId } : {}), lang: t.lang })
export const dcsnItemPath = (t: ContentTarget) => (t.kind === 'single' ? `/dcsn/single/${enc(t.id)}` : `/dcsn/collection/${enc(t.id)}/${enc(t.itemId ?? '')}`)
export const dcsnReviewPath = (t: ContentTarget) => (t.kind === 'single' ? `/dcsn/review/single/${enc(t.id)}` : `/dcsn/review/collection/${enc(t.id)}/${enc(t.itemId ?? '')}`)
export const dcsnVersionOf = (get: Record<string, unknown>): number => Number(get.version ?? 0)

export async function dcsnGetFull(t: ContentTarget, itemId = t.itemId): Promise<Record<string, unknown>> {
  const path = dcsnItemPath({ ...t, itemId })
  const j = (await cmsCall(t.session, 'GET', path, { query: { lang: t.lang } })).json
  if (!isObj(j)) throw new ToolError('臘腸狗後台回傳的內容格式不認得，無法寫入。')
  return j
}

/**
 * 從後台 GET 的回應取要送出的內容：有草稿用草稿，沒有用已發布的；分類簡寫一律轉成完整區塊（送簡寫後台會丟掉分類）：endpoints.md「Category 欄位」。
 */
export function dcsnDraftContentOf(get: Record<string, unknown>, collection: string): ContentBody {
  const d = isObj(get.draft) ? get.draft : {}
  return { article: d.article ?? get.article, aside: toFullCategoryBlocks(d.aside ?? get.aside, collection), ...(d.blocks !== undefined ? { blocks: d.blocks } : {}) }
}

interface Posted { res: DcsnResponse | null, current: Record<string, unknown> }

/**
 * POST 一次；收到 409 就重新 GET 拿最新 version 再送一次（只一次，不是重試同一份 body）。
 * beforeResend 回 true 代表中止重送（res 為 null）。
 * single 沒有可靠的版本提示（GET 沒有 translation_id），不送語系關聯欄位、也不做模式偵測；collection 才偵測。
 */
export async function dcsnPostWithRetry(
  t: ContentTarget,
  path: string,
  first: Record<string, unknown>,
  contentOf: (get: Record<string, unknown>) => ContentBody,
  beforeResend?: (fresh: Record<string, unknown>) => Promise<boolean>,
): Promise<Posted> {
  let current = first
  for (let attempt = 0; ; attempt++) {
    const send = (body: Record<string, unknown>) => t.session.call('POST', path, { query: { lang: t.lang }, body: { json: body } })
    const res = t.kind === 'single'
      ? await send(prepareSingleBody(current, contentOf(current), t.lang))
      : (await detectRelationMode(t.siteId, mode => send(prepareCollectionBody(current, contentOf(current), mode, t.lang)), relationModeHint(current))).res
    if (res.status !== 409 || attempt >= 1) return { res, current }
    current = await dcsnGetFull(t)
    if (beforeResend && await beforeResend(current)) return { res: null, current }
  }
}

/** 區塊清單：[block…]、{blocks:[…]}，或 { <key>: block }（aside 的簡寫形狀）。 */
function blockListOf(v: unknown): Record<string, unknown>[] {
  if (Array.isArray(v)) return v.filter(isObj)
  if (!isObj(v)) return []
  if (Array.isArray(v.blocks)) return v.blocks.filter(isObj)
  return Object.entries(v).filter(([, b]) => isObj(b)).map(([k, b]) => ({ key: k, ...(b as Record<string, unknown>) }))
}

const isFieldList = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.every(isObj)

/** 送出的每個欄位（有 value 的）都要在草稿裡找到同 key 的欄位，值相同。 */
function fieldsMatch(sent: unknown, draft: unknown): boolean {
  if (!isFieldList(sent)) return true
  const got = isFieldList(draft) ? draft : []
  return sent.every((f) => {
    if (typeof f.key !== 'string' || !('value' in f)) return true
    const d = got.find(x => x.key === f.key)
    return d !== undefined && valueMatch(f.value, d.value)
  })
}

/**
 * 欄位值比對：null／undefined 與空字串視為相同（SIT 會把空字串日期存成 null）。
 * flexible 的值是 [{key, fields:[…]}…]：照順序一筆一筆比 key 與送出的欄位；其他陣列照順序比；物件只比送出的 key。
 */
function valueMatch(sent: unknown, draft: unknown): boolean {
  const blank = (v: unknown) => v === null || v === undefined || v === ''
  if (blank(sent) || blank(draft)) return blank(sent) && blank(draft)
  if (Array.isArray(sent)) {
    if (!Array.isArray(draft) || draft.length !== sent.length) return false
    return sent.every((s, i) => {
      const d = draft[i]
      if (isObj(s) && Array.isArray(s.fields)) return isObj(d) && d.key === s.key && fieldsMatch(s.fields, d.fields)
      return valueMatch(s, d)
    })
  }
  if (isObj(sent)) return isObj(draft) && Object.entries(sent).every(([k, v]) => valueMatch(v, draft[k]))
  return sent === draft
}

/** 送出的每個區塊都要在草稿裡找到同 key 的區塊，而且送出的欄位值都相同。 */
function blocksMatch(sent: unknown, draft: unknown): boolean {
  const got = blockListOf(draft)
  return blockListOf(sent).every((b) => {
    const d = got.find(x => x.key === b.key)
    return d !== undefined && fieldsMatch(b.fields, d.fields)
  })
}

/**
 * 後台的草稿是不是我們剛送出的內容？只比我們送出的每個區塊、每個欄位的值（2026-12-11 SIT 實測：後台存草稿時會把內容跟完整 schema 合併，
 * 補上沒送的區塊、空字串存成 null、多出 language／visible，整份比對永遠不相等）。後台多出來的區塊與欄位不管；blocks 有送才比。
 * aside 的分類簡寫兩邊都先轉成完整區塊再比。
 */
export function dcsnSameContent(draft: unknown, sent: ContentBody, collection: string): boolean {
  if (!isObj(draft)) return false
  if (!blocksMatch(sent.article, draft.article)) return false
  if (!blocksMatch(toFullCategoryBlocks(sent.aside, collection), toFullCategoryBlocks(draft.aside, collection))) return false
  return sent.blocks === undefined || blocksMatch(sent.blocks, draft.blocks)
}

// ---- 快照清單與還原（console）----

export const SNAPSHOT_PAGE_SIZE = 50

const httpError = (statusCode: number, statusMessage: string, message: string) => createError({ statusCode, statusMessage, message })

async function siteNames(deps: DcsnDeps): Promise<Map<string, { key: string, name: string }>> {
  return new Map((await deps.repo.list()).map(s => [s.id, { key: s.key, name: s.name }]))
}

function listItemOf(r: SnapshotSummary, sites: Map<string, { key: string, name: string }>): SnapshotListItem {
  return {
    id: r.id, siteId: r.siteId, siteKey: sites.get(r.siteId)?.key ?? '', siteName: sites.get(r.siteId)?.name ?? '',
    kind: r.kind, contentId: r.contentId, itemId: r.itemId, lang: r.lang, action: r.action,
    actorName: r.actor.name, createdAt: r.createdAt.toISOString(),
    restored: r.restoredAt !== null, restoredAt: r.restoredAt?.toISOString() ?? null, restoredByName: r.restoredBy?.name ?? '',
    afterVersion: r.afterVersion,
  }
}

/** 快照清單：新到舊，每頁 50 筆，不含內容全文。 */
export async function listSnapshots(deps: DcsnDeps, q: { siteId?: string, page: number }): Promise<SnapshotListPage> {
  const page = Number.isInteger(q.page) && q.page > 0 ? q.page : 1
  const rows = await deps.snapshots.list({ ...(q.siteId ? { siteId: q.siteId } : {}), skip: (page - 1) * SNAPSHOT_PAGE_SIZE, limit: SNAPSHOT_PAGE_SIZE + 1 })
  const sites = await siteNames(deps)
  return { page, pageSize: SNAPSHOT_PAGE_SIZE, hasMore: rows.length > SNAPSHOT_PAGE_SIZE, items: rows.slice(0, SNAPSHOT_PAGE_SIZE).map(r => listItemOf(r, sites)) }
}

/** 單筆快照（含寫入前的內容）。 */
export async function getSnapshot(deps: DcsnDeps, id: string): Promise<SnapshotListItem & { before: unknown }> {
  const snap = await deps.snapshots.findById(String(id))
  if (!snap) throw httpError(404, 'not_found', '找不到這份快照')
  const { before, ...summary } = snap
  return { ...listItemOf(summary, await siteNames(deps)), before }
}

/**
 * 還原要寫回的內容。publish 快照：回到發布前上線的版本（before 頂層已發布的內容，不用當時的草稿）；
 * write 快照：有草稿用草稿，沒有用 before 頂層。blocks 草稿沒帶就退回 before.blocks。分類一律轉完整區塊。
 */
function restoreContentOf(before: Record<string, unknown>, action: SnapshotAction, collection: string): ContentBody {
  const src = action !== 'publish' && isObj(before.draft) ? before.draft : before
  const blocks = src.blocks ?? before.blocks
  return { article: src.article ?? before.article, aside: toFullCategoryBlocks(src.aside ?? before.aside, collection), ...(blocks !== undefined ? { blocks } : {}) }
}

const restoreRaw = (before: Record<string, unknown>, action: SnapshotAction) => rawContentOf(action !== 'publish' ? before : { ...before, draft: null })

const rawContentOf = (get: Record<string, unknown>) => {
  const d = isObj(get.draft) ? get.draft : get
  return { article: d.article ?? null, aside: d.aside ?? null, blocks: d.blocks ?? null }
}

/** 臘腸狗後台的錯誤轉成 console 的 502（訊息沿用 MCP 的中文說明，不帶帳密或回應內容）。 */
function toHttp(e: unknown): unknown {
  if ((e as { statusCode?: unknown } | null)?.statusCode !== undefined) return e
  return httpError(502, 'bad_gateway', toolError(e).content.map(c => (c.type === 'text' ? c.text : '')).join(''))
}

const errorCodeOf = (e: unknown): string => {
  if (e instanceof DcsnHttpError) return e.code
  if (e instanceof ToolError) return 'tool_error'
  const m = (e as { statusMessage?: unknown } | null)?.statusMessage
  return typeof m === 'string' ? m : 'unknown'
}

/**
 * 用快照還原內容：寫回草稿（publish: true 時接著發布）。
 *  - create 快照不能還原。
 *  - 目前的 version 跟快照的 afterVersion 不同（或 afterVersion 是 null，無法證明沒被改過）而且沒帶 confirmChanged：回 needs_confirm 與差異，不寫入。
 *  - 寫入前先存目前狀態的快照（action write、actor 是 console 使用者），所以還原本身也能再還原。
 *  - 草稿從此屬於這位 console 使用者：清掉 AI 的草稿標記，之後 AI 寫入會當成別人的草稿而詢問。
 * 寫入與發布沿用 MCP 寫入工具的同一套流程（完整分類區塊、語系關聯模式、409 重新讀取後只重送一次）。
 */
export async function restoreSnapshot(
  deps: DcsnDeps,
  user: { sub: string, name: string },
  snapshotId: string,
  opts: { publish: boolean, confirmChanged?: boolean },
): Promise<{ status: 'restored' } | { status: 'needs_confirm', diff: SnapshotRestoreDiff }> {
  const snap = await deps.snapshots.findById(String(snapshotId))
  if (!snap) throw httpError(404, 'not_found', '找不到這份快照')
  if (snap.action === 'create') throw httpError(400, 'bad_request', '這筆是 AI 新增的，要刪除請到後台處理')
  if (!isObj(snap.before)) throw httpError(400, 'bad_request', '這份快照沒有可還原的內容')
  const before = snap.before
  const site = await deps.repo.findById(snap.siteId)
  if (!site) throw httpError(404, 'not_found', '這份快照的站台已經不存在')
  await assertDcsnAuditReady(deps)

  const common = {
    actor: { sub: user.sub, name: user.name }, module: 'dcsn', ip: deps.ip, action: 'dcsn.content.restore' as const,
    target: `${site.key}/${snap.kind}/${snap.contentId}${snap.itemId ? `/${snap.itemId}` : ''}/${snap.lang}`.slice(0, 200),
  }
  const changes: NonNullable<AuditInput['changes']> = { publish: [null, opts.publish], snapshotId: [null, snap.id] }
  try {
    const out = await withSiteLock(site.id, async () => {
      const t: ContentTarget = {
        siteId: site.id, siteKey: site.key, session: getDcsnSession(siteCredentials(site), deps.key),
        kind: snap.kind, id: snap.contentId, ...(snap.itemId ? { itemId: snap.itemId } : {}), lang: snap.lang,
      }
      const key = dcsnKeyOf(t)
      const first = await dcsnGetFull(t)
      if (opts.confirmChanged !== true && (snap.afterVersion === null || dcsnVersionOf(first) !== snap.afterVersion)) {
        return { status: 'needs_confirm' as const, diff: { current: rawContentOf(first), snapshot: restoreRaw(before, snap.action) } }
      }
      const content = restoreContentOf(before, snap.action, t.id)
      let currentId = await snapshotBefore(deps.snapshots, { key, action: 'write', before: first, actor: user })
      changes.currentSnapshotId = [null, currentId]
      const posted = await dcsnPostWithRetry(t, dcsnItemPath(t), first, () => content, async (fresh) => {
        // 重新讀到的內容跟當初存快照時不同，要再存一份，才會是「這次真正被蓋掉的內容」
        if (stableHash(fresh) !== stableHash(first)) currentId = await snapshotBefore(deps.snapshots, { key, action: 'write', before: fresh, actor: user })
        return false
      })
      assertCmsOk(posted.res!)
      let latest = await dcsnGetFull(t)
      if (opts.publish) {
        if (!isObj(latest.draft)) throw httpError(409, 'conflict', '還原後找不到草稿（可能有人剛發布或刪除），沒有發布。請重新整理後再確認。')
        // 寫入到讀回之間若有人在後台存了別的草稿，不能把沒看過的內容發布出去
        if (!dcsnSameContent(latest.draft, content, t.id)) throw httpError(409, 'conflict', '草稿已還原，但後台的草稿剛剛被別人改過，沒有發布。請重新整理後確認內容再發布。')
        const draftHash = stableHash(latest.draft)
        const review = await dcsnPostWithRetry(t, dcsnReviewPath(t), latest, g => dcsnDraftContentOf(g, t.id), async fresh => !isObj(fresh.draft) || stableHash(fresh.draft) !== draftHash)
        if (!review.res) throw httpError(409, 'conflict', '發布過程中草稿被換成別的內容（可能有人剛存過），為了不發布沒看過的內容，沒有發布。草稿已還原，請重新確認後再發布。')
        assertCmsOk(review.res)
        latest = await dcsnGetFull(t)
      }
      await deps.marks.remove(key)
      await setSnapshotAfterVersion(deps.snapshots, currentId, dcsnVersionOf(latest))
      await deps.snapshots.markRestored(snap.id, { sub: user.sub, name: user.name }, new Date())
      return { status: 'restored' as const }
    })
    if (out.status === 'restored') await deps.audit({ ...common, result: 'ok', changes })
    return out
  } catch (e) {
    await deps.audit({ ...common, result: 'error', errorCode: errorCodeOf(e), changes })
    throw toHttp(e)
  }
}

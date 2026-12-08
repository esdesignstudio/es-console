// 內容寫入的純邏輯：草稿守門（指紋）、快照、分類區塊、collection 寫入 body、slug、站台鎖。
// Nitro 會自動匯入這裡的匯出（server/utils 頂層），名稱要避開核心與其他 layer 已有的名稱。
import { stableHash } from './secret'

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
  createdAt: Date
}

export type SnapshotInsert = Omit<SnapshotDoc, 'id' | 'createdAt' | 'afterVersion'>

/** 快照儲存層。還原（Task 10）與清理（Task 12）要用的查詢之後再加。 */
export interface SnapshotRepo {
  insert(doc: SnapshotInsert): Promise<SnapshotDoc>
  setAfterVersion(id: string, version: number): Promise<void>
  findById(id: string): Promise<SnapshotDoc | null>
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

// 寫入工具：write_single_draft、save_collection_item、publish。
// 每次寫入的順序：站台已打開 → 讀現況 → 草稿守門 → 存快照 → 寫入（409 重新讀 version 只重送一次）→ 記草稿指紋 → 記操作紀錄。
// 任何由 AI 帶進來的路徑片段（id、itemId）都要 encodeURIComponent；語系只走 query，且必須在站台語系清單裡。
// 操作紀錄的 changes 只放 id、slug、version、snapshotId，不放內容全文。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { AuditInput } from '../../../../../../server/utils/audit'
import {
  checkDraft, dcsnDraftContentOf, expandSimpleSection, isSimpleSection, dcsnGetFull, dcsnItemPath, dcsnKeyOf, dcsnPostWithRetry, dcsnReviewPath, dcsnSameContent, dcsnVersionOf,
  recordDraftMark, setSnapshotAfterVersion, snapshotBefore, toFullCategoryBlocks, uniqueSlug, withSiteLock,
  type ContentBody, type ContentTarget, type SnapshotAction,
} from '../../content'
import { DcsnHttpError, type DcsnResponse } from '../../http'
import { stableHash } from '../../secret'
import type { DcsnSession } from '../../session'
import { assertDcsnAuditReady } from '../../sites'
import { ToolError, assertCmsOk, cmsCall, runTool, type McpContext } from '../context'
import { assertLang, slugsOf } from './read'

const enc = encodeURIComponent
const SITE = z.string().min(1).describe('站台代號（key），由 list_sites 取得')
const ID = z.string().min(1).describe('內容類型 id，由 site_overview 取得')
const LANG = z.string().min(1).describe('語系，必須是 site_overview 列出的值')
const BLOCKS = z.union([z.array(z.record(z.string(), z.unknown())), z.record(z.string(), z.unknown())])
const CONTENT = z.object({
  article: BLOCKS.describe('article 區塊。可以用簡寫 { <區塊key>: { <欄位key>: 值 } }（例如 { default: { title: "…", slug: "…" } }），console 會照 schema（新增）或這一筆現在的內容（修改）展開，沒提到的欄位保留原值；也可以照 get_schema 的完整區塊陣列送'),
  aside: BLOCKS.describe('aside 區塊（SEO、分類等）。簡寫同 article，例如 { seo: { og_title: "…" }, category_<分類id>: { selected: [...] } }；給 {} 代表不改'),
  blocks: BLOCKS.optional().describe('blocks（有才給）'),
}).describe('要寫入的內容。完整區塊陣列：整份取代草稿；簡寫：只改提到的欄位，其他保留')
const OVERWRITE = z.boolean().optional().describe('目標已經有別人的草稿時，要先問 PM；PM 同意覆蓋後才帶 true 再呼叫一次（覆蓋前 console 會先存快照）')

const WRITE_NOTE = '只存草稿，不會發布。'
const PAGE_SIZE = 50
const MAX_PAGES = 500

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const auditTarget = (t: Pick<ContentTarget, 'siteKey' | 'kind' | 'id' | 'itemId' | 'lang'>) =>
  `${t.siteKey}/${t.kind}/${t.id}${t.itemId ? `/${t.itemId}` : ''}/${t.lang}`.slice(0, 200)

// ---- 草稿摘要（擋下時給 AI 看，讓它拿去問 PM）----

/** 集合層級的設定與系統欄位：每一筆都一樣或不是內容，不放進摘要。 */
const SUMMARY_SKIP_BLOCKS = new Set(['post_meta', 'post_status', 'icon', 'language'])

const stripHtml = (v: string) => v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()

/**
 * 只收欄位「填的值」：字串、多語 map 的字串；flexible 的值往下收每一筆的欄位值。
 * 不看 options、flexible 範本、label 等 schema 資訊（2026-12-11 SIT：草稿會帶完整 schema，原本會把下拉選項也收進來）。
 */
function collectValue(v: unknown, out: string[]): void {
  if (typeof v === 'string') {
    const t = stripHtml(v)
    if (t) out.push(t)
  } else if (Array.isArray(v)) {
    for (const x of v) {
      if (isObj(x) && Array.isArray(x.fields)) collectFields(x.fields, out)
      else if (typeof x === 'string') collectValue(x, out)
    }
  } else if (isObj(v)) {
    for (const x of Object.values(v)) if (typeof x === 'string') collectValue(x, out)
  }
}

function collectFields(fields: unknown, out: string[]): void {
  if (!Array.isArray(fields)) return
  for (const f of fields) if (isObj(f)) collectValue(f.value, out)
}

function collectBlocks(blocks: unknown, out: string[]): void {
  const list = Array.isArray(blocks) ? blocks : isObj(blocks) && Array.isArray(blocks.blocks) ? blocks.blocks : []
  for (const b of list) if (isObj(b) && !SUMMARY_SKIP_BLOCKS.has(String(b.key))) collectFields(b.fields, out)
}

function draftSummary(get: Record<string, unknown>) {
  const draft = isObj(get.draft) ? get.draft : {}
  // SIT 的草稿沒有修改時間欄位（2026-12-11 實測），後台有給才帶
  const modified = draft.updated_at ?? draft.updatedAt ?? draft.modified_at ?? get.updated_at ?? get.updatedAt ?? null
  const parts: string[] = []
  collectBlocks(draft.article, parts)
  collectBlocks(draft.aside, parts)
  return { lastModified: typeof modified === 'string' ? modified : null, preview: parts.join(' ').slice(0, 200) }
}

const blockedResult = (get: Record<string, unknown>) => ({
  written: false,
  reason: 'foreign_draft',
  message: '這一筆已經有別人的草稿（不是你剛寫的）。沒有寫入任何東西。請把下面的草稿摘要給 PM 看，問 PM 要保留、覆蓋還是改成新增一筆；PM 明確同意覆蓋後，帶 overwrite_draft: true 再呼叫一次（覆蓋前 console 會先存快照）。',
  draft: draftSummary(get),
})

const publishBlockedResult = (get: Record<string, unknown>) => ({
  published: false,
  reason: 'foreign_draft',
  message: '這一筆的草稿不是你剛寫的（可能是別人存的，或有人在後台改過）。沒有發布。請把下面的草稿摘要給 PM 看，PM 看過這份草稿而且明確同意發布，才帶 publish_foreign_draft: true 再呼叫一次。',
  draft: draftSummary(get),
})

// ---- 操作紀錄 ----

const errorCodeOf = (e: unknown): string => {
  if (e instanceof DcsnHttpError) return e.code
  return e instanceof ToolError ? 'tool_error' : 'unknown'
}

/** 寫入前先確認操作紀錄可寫；成功或失敗都記一筆。run 回 noop 代表沒有實際寫入（例如被草稿守門擋下），不記。 */
async function audited(
  ctx: McpContext,
  action: Extract<AuditInput['action'], 'dcsn.content.write' | 'dcsn.content.create' | 'dcsn.content.publish'>,
  target: string,
  run: () => Promise<{ result: unknown, changes?: AuditInput['changes'], noop?: boolean }>,
): Promise<unknown> {
  try {
    await assertDcsnAuditReady(ctx.deps)
  } catch {
    throw new ToolError('操作紀錄暫時無法寫入，為了安全先不執行這個操作，請稍後再試。')
  }
  const common = { actor: ctx.user, module: 'dcsn', ip: ctx.ip, action, target }
  let out: Awaited<ReturnType<typeof run>>
  try {
    out = await run()
  } catch (e) {
    await ctx.deps.audit({ ...common, result: 'error', errorCode: errorCodeOf(e) })
    throw e
  }
  if (!out.noop) await ctx.deps.audit({ ...common, result: 'ok', ...(out.changes ? { changes: out.changes } : {}) })
  return out.result
}

interface DraftWritten { blocked?: undefined, snapshotId: string, beforeVersion: number | null, afterVersion: number }

/** 寫入草稿並記下指紋與快照的 afterVersion。snapshotId 已存好（呼叫端負責「先存快照」）。 */
async function sendDraft(ctx: McpContext, t: ContentTarget, first: Record<string, unknown>, content: ContentBody, snapshotId: string, guard: { overwrite: boolean } | null): Promise<DraftWritten | { blocked: Record<string, unknown> }> {
  const key = dcsnKeyOf(t)
  const { marks, snapshots } = ctx.deps
  let snap = snapshotId
  const posted = await dcsnPostWithRetry(t, dcsnItemPath(t), first, () => content, async (fresh) => {
    if (!guard) return false
    if (!guard.overwrite && await checkDraft(marks, key, fresh, ctx.user.sub) === 'foreign') return true
    // 重新讀到的內容跟當初存快照時不同，要再存一份，才會是「這次真正被蓋掉的內容」
    if (stableHash(fresh) !== stableHash(first)) snap = await snapshotBefore(snapshots, { key, action: 'write', before: fresh, actor: ctx.user })
    return false
  })
  if (!posted.res) return { blocked: posted.current }
  assertCmsOk(posted.res)
  const after = await dcsnGetFull(t)
  // POST 到這次 GET 之間若有人存了草稿，這份草稿不是我們寫的：不記指紋（記了會被當成自己的，下次不用 overwrite 就能蓋掉）
  if (dcsnSameContent(after.draft, content, t.id)) await recordDraftMark(marks, key, after, ctx.user.sub)
  else await marks.remove(key)
  await setSnapshotAfterVersion(snapshots, snap, dcsnVersionOf(after))
  return { snapshotId: snap, beforeVersion: first.version === undefined ? null : dcsnVersionOf(first), afterVersion: dcsnVersionOf(after) }
}

/** 既有內容寫成草稿：守門 → 存快照 → 送出。 */
async function writeExisting(ctx: McpContext, t: ContentTarget, content: ContentBody, overwrite: boolean): Promise<DraftWritten | { blocked: Record<string, unknown> }> {
  const first = await dcsnGetFull(t)
  const key = dcsnKeyOf(t)
  if (await checkDraft(ctx.deps.marks, key, first, ctx.user.sub) === 'foreign' && !overwrite) return { blocked: first }
  const snapshotId = await snapshotBefore(ctx.deps.snapshots, { key, action: 'write', before: first, actor: ctx.user })
  return sendDraft(ctx, t, first, content, snapshotId, { overwrite })
}

// ---- 簡寫展開 ----

/**
 * article／aside 用簡寫（{ 區塊key: { 欄位key: 值 } }）時，照 base 展開成後台要的區塊陣列；完整格式原樣不動。
 * base：新增時是 schema，改既有內容時是這一筆現在的內容（有草稿用草稿），所以沒提到的欄位會保留。
 */
async function expandContent(content: ContentBody, base: () => Promise<{ article: unknown, aside: unknown }>): Promise<ContentBody> {
  const a = isSimpleSection(content.article)
  const s = isSimpleSection(content.aside)
  if (!a && !s) return content
  const b = await base()
  return {
    ...content,
    article: a ? expandSimpleSection(content.article as Record<string, Record<string, unknown>>, b.article, 'article') : content.article,
    aside: s ? expandSimpleSection(content.aside as Record<string, Record<string, unknown>>, b.aside, 'aside') : content.aside,
  }
}

const currentBase = (t: ContentTarget) => async () => dcsnDraftContentOf(await dcsnGetFull(t), t.id)
const schemaBase = (t: ContentTarget) => async () => {
  const j = (await cmsCall(t.session, 'GET', `/dcsn/schema/collection/${enc(t.id)}`)).json
  return { article: isObj(j) ? j.article : [], aside: isObj(j) ? j.aside : [] }
}

// ---- collection 新增 ----

/** article 有兩種形狀：{blocks:[…]} 或 [block…]；slug 在 key 為 default 的 block 的 slug 欄位。 */
function slugFieldOf(article: unknown): Record<string, unknown> | null {
  const blocks = Array.isArray(article) ? article : isObj(article) && Array.isArray(article.blocks) ? article.blocks : []
  const block = blocks.find(b => isObj(b) && b.key === 'default')
  const fields = isObj(block) && Array.isArray(block.fields) ? block.fields : []
  const f = fields.find(x => isObj(x) && x.key === 'slug')
  return isObj(f) ? f : null
}

async function collectSlugs(t: ContentTarget): Promise<Set<string>> {
  const slugs = new Set<string>()
  for (let page = 1; page <= MAX_PAGES; page++) {
    const j = (await cmsCall(t.session, 'GET', `/dcsn/collection/${enc(t.id)}`, { query: { page, limit: PAGE_SIZE, lang: t.lang } })).json
    const data = isObj(j) && isObj(j.data) ? j.data : isObj(j) ? j : {}
    const rows = Array.isArray(data.contentList) ? data.contentList : []
    for (const r of rows) {
      for (const s of slugsOf(r)) slugs.add(s)
    }
    const total = typeof data.total === 'number' ? data.total : null
    if (rows.length < PAGE_SIZE || (total !== null && page * PAGE_SIZE >= total)) return slugs
  }
  throw new ToolError('這個集合的筆數太多，無法確認 slug 有沒有重複，請改請工程師處理。')
}

async function createItem(ctx: McpContext, t: ContentTarget, content: ContentBody) {
  return withSiteLock(t.siteId, async () => {
    const article = structuredClone(content.article)
    const field = slugFieldOf(article)
    const wanted = typeof field?.value === 'string' ? field.value.trim() : ''
    if (!field || !wanted) throw new ToolError('新增時一定要給 slug（網址代稱，後台用它判斷網址是否重複）。寫法：article: { default: { title: "標題", slug: "my-slug" } }，或照 get_schema 的區塊陣列格式，在 key 為 default 的區塊填 slug 欄位的 value。')
    const slug = uniqueSlug(await collectSlugs(t), wanted)
    field.value = slug

    // 後台的 /create 只建空殼（內容會被丟掉），但一定要帶含 slug 的 body：endpoints.md「Collection 上稿」
    const created = (await cmsCall(t.session, 'POST', `/dcsn/collection/${enc(t.id)}/create`, {
      query: { lang: t.lang },
      body: { json: { article, aside: content.aside, language: t.lang, visible: true } },
    })).json
    const itemId = isObj(created) && created.id !== undefined ? String(created.id) : ''
    if (!itemId) throw new ToolError('臘腸狗後台建立了項目，但沒有回傳 itemId，請到後台確認有沒有多出空白項目。')
    const item: ContentTarget = { ...t, itemId }
    // 新增時 before 是 null；快照在寫內容之前就存好，寫入失敗也留得下這個空殼的紀錄
    const snapshotId = await snapshotBefore(ctx.deps.snapshots, { key: dcsnKeyOf(item), action: 'create', before: null, actor: ctx.user })
    try {
      const shell = await dcsnGetFull(item)
      const out = await sendDraft(ctx, item, shell, { ...content, article }, snapshotId, null)
      if (out.blocked) throw new ToolError('寫入時發生衝突。')
      return { itemId, slug, wanted, snapshotId, afterVersion: out.afterVersion }
    } catch (e) {
      if (e instanceof ToolError) throw new ToolError(`已在後台建立空白項目（itemId: ${itemId}），但寫入內容失敗：${e.message} 請用這個 itemId 重新寫入這一筆，不要再新增。`)
      throw e
    }
  })
}

// ---- 註冊 ----

export function registerWriteTools(server: McpServer, ctx: McpContext): void {
  server.registerTool('write_single_draft', {
    title: '寫入單頁草稿',
    description: `把內容存成單頁（single）的草稿。${WRITE_NOTE}寫之前先用 get_schema、read_content 讀過結構與現有內容；content 用完整區塊陣列時整份取代草稿；用簡寫 { 區塊key: { 欄位key: 值 } } 時只改提到的欄位。若這一筆已經有別人的草稿，會先擋下並回傳草稿摘要（草稿各欄位內容的前 200 字；後台有提供時附最後修改時間），這時要問 PM 要不要覆蓋，PM 同意再帶 overwrite_draft: true。每次寫入前 console 會先存快照。`,
    inputSchema: { site: SITE, id: ID, lang: LANG, content: CONTENT, overwrite_draft: OVERWRITE },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ({ site, id, lang, content, overwrite_draft }) => runTool(async () => {
    const { site: s, session } = await ctx.sites.resolve(site)
    await assertLang(session, lang)
    const t: ContentTarget = { siteId: s.id, siteKey: s.key, session, kind: 'single', id, lang }
    return audited(ctx, 'dcsn.content.write', auditTarget(t), async () => {
      const expanded = await expandContent(content, currentBase(t))
      const out = await writeExisting(ctx, t, { ...expanded, aside: toFullCategoryBlocks(expanded.aside, id) as ContentBody['aside'] }, overwrite_draft === true)
      if (out.blocked) return { result: blockedResult(out.blocked), noop: true }
      return {
        result: { written: true, published: false, version: out.afterVersion, snapshotId: out.snapshotId, message: `已存成草稿，尚未發布。` },
        changes: { version: [out.beforeVersion, out.afterVersion], snapshotId: [null, out.snapshotId] },
      }
    })
  }))

  server.registerTool('save_collection_item', {
    title: '寫入集合項目',
    description: `把內容存成集合（collection）項目的草稿。${WRITE_NOTE}article 與 aside 可以用簡寫 { 區塊key: { 欄位key: 值 } }（例如 article: { default: { title, slug } }），console 會展開成後台要的格式。不給 itemId 就是新增一筆：article 的 default 區塊要有 slug，slug 跟既有的重複時會自動加 -2、-3，回傳實際用的 slug 與新的 itemId；新增一律一筆一筆做。給 itemId 就是改既有那一筆（完整格式整份取代草稿，簡寫只改提到的欄位），若那一筆已有別人的草稿會先擋下並回傳草稿摘要，要問 PM 同意覆蓋才帶 overwrite_draft: true。aside 的分類欄位可以直接寫 { category_<分類id>: { selected: [...] } }，console 會轉成後台要的完整格式。每次寫入前 console 會先存快照。`,
    inputSchema: { site: SITE, id: ID, lang: LANG, content: CONTENT, itemId: z.string().min(1).optional().describe('要修改的那一筆；不給就是新增'), overwrite_draft: OVERWRITE },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, ({ site, id, lang, content, itemId, overwrite_draft }) => runTool(async () => {
    const { site: s, session } = await ctx.sites.resolve(site)
    await assertLang(session, lang)
    const t: ContentTarget = { siteId: s.id, siteKey: s.key, session, kind: 'collection', id, lang, ...(itemId ? { itemId } : {}) }
    const prepare = (c: ContentBody): ContentBody => ({ ...c, aside: toFullCategoryBlocks(c.aside, id) as ContentBody['aside'] })
    if (itemId) {
      return audited(ctx, 'dcsn.content.write', auditTarget(t), async () => {
        const out = await writeExisting(ctx, t, prepare(await expandContent(content, currentBase(t))), overwrite_draft === true)
        if (out.blocked) return { result: blockedResult(out.blocked), noop: true }
        return {
          result: { written: true, itemId, published: false, version: out.afterVersion, snapshotId: out.snapshotId, message: '已存成草稿，尚未發布。' },
          changes: { version: [out.beforeVersion, out.afterVersion], snapshotId: [null, out.snapshotId] },
        }
      })
    }
    return audited(ctx, 'dcsn.content.create', auditTarget(t), async () => {
      const out = await createItem(ctx, t, prepare(await expandContent(content, schemaBase(t))))
      return {
        result: {
          written: true, itemId: out.itemId, slug: out.slug, slugAdjusted: out.slug !== out.wanted, published: false,
          version: out.afterVersion, snapshotId: out.snapshotId, message: '已新增並存成草稿，尚未發布。',
        },
        changes: { itemId: [null, out.itemId], slug: [null, out.slug], version: [null, out.afterVersion], snapshotId: [null, out.snapshotId] },
      }
    })
  }))

  server.registerTool('publish', {
    title: '發布',
    description: '把某一筆的草稿發布到線上（前台馬上看得到）。發布前必須先得到 PM 明確同意（要說清楚是哪個站台、哪一頁或哪一筆、哪個語系），不能因為內容寫完就自己發布。只能發布已經存在的草稿；沒有草稿會回報錯誤。如果草稿不是你剛寫的（別人存的，或有人在後台改過），會先擋下並回傳草稿摘要，要讓 PM 看過這份草稿並明確同意，才帶 publish_foreign_draft: true 再呼叫一次。發布前 console 會先存快照。',
    inputSchema: {
      site: SITE,
      kind: z.enum(['single', 'collection']).describe('single 單頁或 collection 集合'),
      id: ID,
      lang: LANG,
      itemId: z.string().min(1).optional().describe('kind 是 collection 時必填：要發布的那一筆'),
      publish_foreign_draft: z.boolean().optional().describe('草稿不是你剛寫的時，PM 看過草稿摘要並明確同意發布，才帶 true'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, ({ site, kind, id, lang, itemId, publish_foreign_draft }) => runTool(async () => {
    const { site: s, session } = await ctx.sites.resolve(site)
    if (kind === 'collection' && !itemId) throw new ToolError('發布集合項目要帶 itemId。')
    await assertLang(session, lang)
    const t: ContentTarget = { siteId: s.id, siteKey: s.key, session, kind, id, lang, ...(kind === 'collection' ? { itemId } : {}) }
    const key = dcsnKeyOf(t)
    return audited(ctx, 'dcsn.content.publish', auditTarget(t), async () => {
      const first = await dcsnGetFull(t)
      if (!isObj(first.draft)) throw new ToolError('這一筆目前沒有未發布的草稿，不需要發布。')
      if (await checkDraft(ctx.deps.marks, key, first, ctx.user.sub) === 'foreign' && publish_foreign_draft !== true) {
        return { result: publishBlockedResult(first), noop: true }
      }
      const firstDraftHash = stableHash(first.draft)
      const snapshotId = await snapshotBefore(ctx.deps.snapshots, { key, action: 'publish' satisfies SnapshotAction, before: first, actor: ctx.user })
      // 後台的 review 要帶完整 body（同存草稿）：endpoints.md「Single page 寫入流程」；內容取當下的草稿。
      const draftOf = (get: Record<string, unknown>): ContentBody => dcsnDraftContentOf(get, id)
      const posted = await dcsnPostWithRetry(t, dcsnReviewPath(t), first, draftOf, async fresh => !isObj(fresh.draft) || stableHash(fresh.draft) !== firstDraftHash)
      if (!posted.res) throw new ToolError('發布過程中發現草稿已經不見了或被換成別的內容（可能有人剛存過、發布過或刪除），為了不發布 PM 沒看過的內容，沒有發布。請重新讀取草稿、跟 PM 確認後再發布。')
      assertCmsOk(posted.res)
      const after = await dcsnGetFull(t)
      // 發布後本來就不該有自己的草稿；再 GET 到的草稿一定是別人剛存的，不能記成自己的
      await ctx.deps.marks.remove(key)
      await setSnapshotAfterVersion(ctx.deps.snapshots, snapshotId, dcsnVersionOf(after))
      return {
        result: { published: true, ...(itemId ? { itemId } : {}), version: dcsnVersionOf(after), snapshotId, message: '已發布。' },
        changes: { version: [dcsnVersionOf(first), dcsnVersionOf(after)], snapshotId: [null, snapshotId] },
      }
    })
  }))
}

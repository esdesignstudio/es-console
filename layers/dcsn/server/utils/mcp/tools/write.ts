// 寫入工具：write_single_draft、save_collection_item、publish。
// 每次寫入的順序：站台已打開 → 讀現況 → 草稿守門 → 存快照 → 寫入（409 重新讀 version 只重送一次）→ 記草稿指紋 → 記操作紀錄。
// 任何由 AI 帶進來的路徑片段（id、itemId）都要 encodeURIComponent；語系只走 query，且必須在站台語系清單裡。
// 操作紀錄的 changes 只放 id、slug、version、snapshotId，不放內容全文。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { AuditInput } from '../../../../../../server/utils/audit'
import {
  checkDraft, detectRelationMode, prepareCollectionBody, prepareSingleBody, recordDraftMark, relationModeHint, setSnapshotAfterVersion, snapshotBefore,
  toFullCategoryBlocks, uniqueSlug, withSiteLock, type DraftKey, type SnapshotAction,
} from '../../content'
import { DcsnHttpError, type DcsnResponse } from '../../http'
import { stableHash } from '../../secret'
import type { DcsnSession } from '../../session'
import { assertDcsnAuditReady } from '../../sites'
import { ToolError, assertCmsOk, cmsCall, runTool, type McpContext } from '../context'
import { assertLang, summaryOf } from './read'

const enc = encodeURIComponent
const SITE = z.string().min(1).describe('站台代號（key），由 list_sites 取得')
const ID = z.string().min(1).describe('內容類型 id，由 site_overview 取得')
const LANG = z.string().min(1).describe('語系，必須是 site_overview 列出的值')
const BLOCKS = z.union([z.array(z.record(z.string(), z.unknown())), z.record(z.string(), z.unknown())])
const CONTENT = z.object({
  article: BLOCKS.describe('article 區塊（照 get_schema 與既有內容的形狀）'),
  aside: BLOCKS.describe('aside 區塊（SEO、分類等；分類簡寫會自動轉成後台要的完整區塊）'),
  blocks: BLOCKS.optional().describe('blocks（有才給）'),
}).describe('要寫入的內容，整份取代草稿，不是只送改的欄位')
const OVERWRITE = z.boolean().optional().describe('目標已經有別人的草稿時，要先問 PM；PM 同意覆蓋後才帶 true 再呼叫一次（覆蓋前 console 會先存快照）')

const WRITE_NOTE = '只存草稿，不會發布。'
const PAGE_SIZE = 50
const MAX_PAGES = 500

type Content = z.infer<typeof CONTENT>

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

interface Target {
  siteId: string
  siteKey: string
  session: DcsnSession
  kind: 'single' | 'collection'
  id: string
  itemId?: string
  lang: string
}

const keyOf = (t: Target): DraftKey => ({ siteId: t.siteId, kind: t.kind, id: t.id, ...(t.itemId ? { itemId: t.itemId } : {}), lang: t.lang })
const itemPath = (t: Target) => (t.kind === 'single' ? `/dcsn/single/${enc(t.id)}` : `/dcsn/collection/${enc(t.id)}/${enc(t.itemId ?? '')}`)
const reviewPath = (t: Target) => (t.kind === 'single' ? `/dcsn/review/single/${enc(t.id)}` : `/dcsn/review/collection/${enc(t.id)}/${enc(t.itemId ?? '')}`)
const auditTarget = (t: Pick<Target, 'siteKey' | 'kind' | 'id' | 'itemId' | 'lang'>) =>
  `${t.siteKey}/${t.kind}/${t.id}${t.itemId ? `/${t.itemId}` : ''}/${t.lang}`.slice(0, 200)

async function getFull(t: Target, itemId = t.itemId): Promise<Record<string, unknown>> {
  const path = itemPath({ ...t, itemId })
  const j = (await cmsCall(t.session, 'GET', path, { query: { lang: t.lang } })).json
  if (!isObj(j)) throw new ToolError('臘腸狗後台回傳的內容格式不認得，無法寫入。')
  return j
}

// ---- 草稿摘要（擋下時給 AI 看，讓它拿去問 PM）----

function collectText(v: unknown, out: string[], inValue: boolean): void {
  if (typeof v === 'string') {
    if (inValue) out.push(v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim())
  } else if (Array.isArray(v)) {
    for (const x of v) collectText(x, out, inValue)
  } else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) collectText(x, out, inValue || k === 'value')
  }
}

function draftSummary(get: Record<string, unknown>) {
  const draft = isObj(get.draft) ? get.draft : {}
  const modified = draft.updated_at ?? draft.updatedAt ?? draft.modified_at ?? get.updated_at ?? get.updatedAt ?? null
  const parts: string[] = []
  collectText(draft, parts, false)
  return { lastModified: typeof modified === 'string' ? modified : null, preview: parts.filter(Boolean).join(' ').slice(0, 200) }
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

// ---- 送出（新版／舊版模式判斷 + 409 重送一次）----

interface Posted { res: DcsnResponse | null, current: Record<string, unknown> }

/**
 * POST 一次；收到 409 就重新 GET 拿最新 version 再送一次（只一次，不是重試同一份 body）。
 * beforeResend 回 true 代表中止重送（res 為 null）。
 */
async function postWithRetry(
  t: Target,
  path: string,
  first: Record<string, unknown>,
  contentOf: (get: Record<string, unknown>) => Content,
  beforeResend?: (fresh: Record<string, unknown>) => Promise<boolean>,
): Promise<Posted> {
  let current = first
  for (let attempt = 0; ; attempt++) {
    // single 沒有可靠的版本提示（GET 沒有 translation_id），不送語系關聯欄位、也不做模式偵測；collection 才偵測
    const send = (body: Record<string, unknown>) => t.session.call('POST', path, { query: { lang: t.lang }, body: { json: body } })
    const res = t.kind === 'single'
      ? await send(prepareSingleBody(current, contentOf(current), t.lang))
      : (await detectRelationMode(t.siteId, mode => send(prepareCollectionBody(current, contentOf(current), mode, t.lang)), relationModeHint(current))).res
    if (res.status !== 409 || attempt >= 1) return { res, current }
    current = await getFull(t)
    if (beforeResend && await beforeResend(current)) return { res: null, current }
  }
}

/** 後台回的草稿內容（article、aside、blocks）跟我們送出的一樣嗎？aside 的分類簡寫兩邊都先轉成完整區塊再比。 */
function sameContent(draft: unknown, sent: Content, collection: string): boolean {
  if (!isObj(draft)) return false
  const norm = (c: { article?: unknown, aside?: unknown, blocks?: unknown }) =>
    stableHash({ article: c.article, aside: toFullCategoryBlocks(c.aside, collection), blocks: c.blocks ?? null })
  return norm(draft) === norm(sent)
}

const versionOf = (get: Record<string, unknown>): number => Number(get.version ?? 0)

interface DraftWritten { blocked?: undefined, snapshotId: string, beforeVersion: number | null, afterVersion: number }

/** 寫入草稿並記下指紋與快照的 afterVersion。snapshotId 已存好（呼叫端負責「先存快照」）。 */
async function sendDraft(ctx: McpContext, t: Target, first: Record<string, unknown>, content: Content, snapshotId: string, guard: { overwrite: boolean } | null): Promise<DraftWritten | { blocked: Record<string, unknown> }> {
  const key = keyOf(t)
  const { marks, snapshots } = ctx.deps
  let snap = snapshotId
  const posted = await postWithRetry(t, itemPath(t), first, () => content, async (fresh) => {
    if (!guard) return false
    if (!guard.overwrite && await checkDraft(marks, key, fresh, ctx.user.sub) === 'foreign') return true
    // 重新讀到的內容跟當初存快照時不同，要再存一份，才會是「這次真正被蓋掉的內容」
    if (stableHash(fresh) !== stableHash(first)) snap = await snapshotBefore(snapshots, { key, action: 'write', before: fresh, actor: ctx.user })
    return false
  })
  if (!posted.res) return { blocked: posted.current }
  assertCmsOk(posted.res)
  const after = await getFull(t)
  // POST 到這次 GET 之間若有人存了草稿，這份草稿不是我們寫的：不記指紋（記了會被當成自己的，下次不用 overwrite 就能蓋掉）
  if (sameContent(after.draft, content, t.id)) await recordDraftMark(marks, key, after, ctx.user.sub)
  else await marks.remove(key)
  await setSnapshotAfterVersion(snapshots, snap, versionOf(after))
  return { snapshotId: snap, beforeVersion: first.version === undefined ? null : versionOf(first), afterVersion: versionOf(after) }
}

/** 既有內容寫成草稿：守門 → 存快照 → 送出。 */
async function writeExisting(ctx: McpContext, t: Target, content: Content, overwrite: boolean): Promise<DraftWritten | { blocked: Record<string, unknown> }> {
  const first = await getFull(t)
  const key = keyOf(t)
  if (await checkDraft(ctx.deps.marks, key, first, ctx.user.sub) === 'foreign' && !overwrite) return { blocked: first }
  const snapshotId = await snapshotBefore(ctx.deps.snapshots, { key, action: 'write', before: first, actor: ctx.user })
  return sendDraft(ctx, t, first, content, snapshotId, { overwrite })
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

async function collectSlugs(t: Target): Promise<Set<string>> {
  const slugs = new Set<string>()
  for (let page = 1; page <= MAX_PAGES; page++) {
    const j = (await cmsCall(t.session, 'GET', `/dcsn/collection/${enc(t.id)}`, { query: { page, limit: PAGE_SIZE, lang: t.lang } })).json
    const data = isObj(j) && isObj(j.data) ? j.data : isObj(j) ? j : {}
    const rows = Array.isArray(data.contentList) ? data.contentList : []
    for (const r of rows) {
      const s = summaryOf(r).slug
      if (s) slugs.add(s)
    }
    const total = typeof data.total === 'number' ? data.total : null
    if (rows.length < PAGE_SIZE || (total !== null && page * PAGE_SIZE >= total)) return slugs
  }
  throw new ToolError('這個集合的筆數太多，無法確認 slug 有沒有重複，請改請工程師處理。')
}

async function createItem(ctx: McpContext, t: Target, content: Content) {
  return withSiteLock(t.siteId, async () => {
    const article = structuredClone(content.article)
    const field = slugFieldOf(article)
    const wanted = typeof field?.value === 'string' ? field.value.trim() : ''
    if (!field || !wanted) throw new ToolError('新增時 article 的 default 區塊要有 slug 欄位而且不能是空的（後台用它判斷網址是否重複）。')
    const slug = uniqueSlug(await collectSlugs(t), wanted)
    field.value = slug

    // 後台的 /create 只建空殼（內容會被丟掉），但一定要帶含 slug 的 body：endpoints.md「Collection 上稿」
    const created = (await cmsCall(t.session, 'POST', `/dcsn/collection/${enc(t.id)}/create`, {
      query: { lang: t.lang },
      body: { json: { article, aside: content.aside, language: t.lang, visible: true } },
    })).json
    const itemId = isObj(created) && created.id !== undefined ? String(created.id) : ''
    if (!itemId) throw new ToolError('臘腸狗後台建立了項目，但沒有回傳 itemId，請到後台確認有沒有多出空白項目。')
    const item: Target = { ...t, itemId }
    // 新增時 before 是 null；快照在寫內容之前就存好，寫入失敗也留得下這個空殼的紀錄
    const snapshotId = await snapshotBefore(ctx.deps.snapshots, { key: keyOf(item), action: 'create', before: null, actor: ctx.user })
    try {
      const shell = await getFull(item)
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
    description: `把內容存成單頁（single）的草稿。${WRITE_NOTE}寫之前先用 get_schema、read_content 讀過結構與現有內容；content 是整份取代草稿（article、aside，必要時 blocks），不是只送有改的欄位。若這一筆已經有別人的草稿，會先擋下並回傳草稿摘要（最後修改時間、前 200 字），這時要問 PM 要不要覆蓋，PM 同意再帶 overwrite_draft: true。每次寫入前 console 會先存快照。`,
    inputSchema: { site: SITE, id: ID, lang: LANG, content: CONTENT, overwrite_draft: OVERWRITE },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ({ site, id, lang, content, overwrite_draft }) => runTool(async () => {
    const { site: s, session } = await ctx.sites.resolve(site)
    await assertLang(session, lang)
    const t: Target = { siteId: s.id, siteKey: s.key, session, kind: 'single', id, lang }
    return audited(ctx, 'dcsn.content.write', auditTarget(t), async () => {
      const out = await writeExisting(ctx, t, { ...content, aside: toFullCategoryBlocks(content.aside, id) as Content['aside'] }, overwrite_draft === true)
      if (out.blocked) return { result: blockedResult(out.blocked), noop: true }
      return {
        result: { written: true, published: false, version: out.afterVersion, snapshotId: out.snapshotId, message: `已存成草稿，尚未發布。` },
        changes: { version: [out.beforeVersion, out.afterVersion], snapshotId: [null, out.snapshotId] },
      }
    })
  }))

  server.registerTool('save_collection_item', {
    title: '寫入集合項目',
    description: `把內容存成集合（collection）項目的草稿。${WRITE_NOTE}不給 itemId 就是新增一筆：article 的 default 區塊要有 slug，slug 跟既有的重複時會自動加 -2、-3，回傳實際用的 slug 與新的 itemId；新增一律一筆一筆做。給 itemId 就是改既有那一筆（整份取代草稿），若那一筆已有別人的草稿會先擋下並回傳草稿摘要，要問 PM 同意覆蓋才帶 overwrite_draft: true。aside 的分類欄位可以直接寫 { category_<分類id>: { selected: [...] } }，console 會轉成後台要的完整格式。每次寫入前 console 會先存快照。`,
    inputSchema: { site: SITE, id: ID, lang: LANG, content: CONTENT, itemId: z.string().min(1).optional().describe('要修改的那一筆；不給就是新增'), overwrite_draft: OVERWRITE },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, ({ site, id, lang, content, itemId, overwrite_draft }) => runTool(async () => {
    const { site: s, session } = await ctx.sites.resolve(site)
    await assertLang(session, lang)
    const t: Target = { siteId: s.id, siteKey: s.key, session, kind: 'collection', id, lang, ...(itemId ? { itemId } : {}) }
    const prepared: Content = { ...content, aside: toFullCategoryBlocks(content.aside, id) as Content['aside'] }
    if (itemId) {
      return audited(ctx, 'dcsn.content.write', auditTarget(t), async () => {
        const out = await writeExisting(ctx, t, prepared, overwrite_draft === true)
        if (out.blocked) return { result: blockedResult(out.blocked), noop: true }
        return {
          result: { written: true, itemId, published: false, version: out.afterVersion, snapshotId: out.snapshotId, message: '已存成草稿，尚未發布。' },
          changes: { version: [out.beforeVersion, out.afterVersion], snapshotId: [null, out.snapshotId] },
        }
      })
    }
    return audited(ctx, 'dcsn.content.create', auditTarget(t), async () => {
      const out = await createItem(ctx, t, prepared)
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
    const t: Target = { siteId: s.id, siteKey: s.key, session, kind, id, lang, ...(kind === 'collection' ? { itemId } : {}) }
    const key = keyOf(t)
    return audited(ctx, 'dcsn.content.publish', auditTarget(t), async () => {
      const first = await getFull(t)
      if (!isObj(first.draft)) throw new ToolError('這一筆目前沒有未發布的草稿，不需要發布。')
      if (await checkDraft(ctx.deps.marks, key, first, ctx.user.sub) === 'foreign' && publish_foreign_draft !== true) {
        return { result: publishBlockedResult(first), noop: true }
      }
      const firstDraftHash = stableHash(first.draft)
      const snapshotId = await snapshotBefore(ctx.deps.snapshots, { key, action: 'publish' satisfies SnapshotAction, before: first, actor: ctx.user })
      // 後台的 review 要帶完整 body（同存草稿）：endpoints.md「Single page 寫入流程」；內容取當下的草稿。
      const draftOf = (get: Record<string, unknown>): Content => {
        const d = isObj(get.draft) ? get.draft : {}
        // GET 回來的分類是簡寫，送出時會被後台丟掉（分類被洗掉），所以一定先轉成完整區塊：endpoints.md「Category 欄位」
        return { article: (d.article ?? get.article) as Content['article'], aside: toFullCategoryBlocks(d.aside ?? get.aside, id) as Content['aside'], ...(d.blocks !== undefined ? { blocks: d.blocks as Content['blocks'] } : {}) }
      }
      const posted = await postWithRetry(t, reviewPath(t), first, draftOf, async fresh => !isObj(fresh.draft) || stableHash(fresh.draft) !== firstDraftHash)
      if (!posted.res) throw new ToolError('發布過程中發現草稿已經不見了或被換成別的內容（可能有人剛存過、發布過或刪除），為了不發布 PM 沒看過的內容，沒有發布。請重新讀取草稿、跟 PM 確認後再發布。')
      assertCmsOk(posted.res)
      const after = await getFull(t)
      // 發布後本來就不該有自己的草稿；再 GET 到的草稿一定是別人剛存的，不能記成自己的
      await ctx.deps.marks.remove(key)
      await setSnapshotAfterVersion(ctx.deps.snapshots, snapshotId, versionOf(after))
      return {
        result: { published: true, ...(itemId ? { itemId } : {}), version: versionOf(after), snapshotId, message: '已發布。' },
        changes: { version: [versionOf(first), versionOf(after)], snapshotId: [null, snapshotId] },
      }
    })
  }))
}

// 唯讀工具：list_sites、site_overview、get_schema、read_content、list_media、list_categories。
// 任何由 AI 帶進來的路徑片段（id、itemId、categoryId、collection）都要 encodeURIComponent。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { ToolError, cmsCall, runTool, type McpContext } from '../context'
import type { DcsnSession } from '../../session'

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const
const enc = encodeURIComponent
const SITE = z.string().min(1).describe('站台代號（key），由 list_sites 取得')
const KIND_ALL = z.enum(['single', 'collection', 'category']).describe('內容類型：single 單頁、collection 集合、category 分類')
const PAGE_SIZE = 50
const MEDIA_LIMIT = 20

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** 名稱可能是字串，也可能是 {語系: 字串}；轉成一個字串。 */
function nameOf(v: unknown): string {
  if (typeof v === 'string') return v
  if (isObj(v)) {
    const pick = v['zh-TW'] ?? v.zh_TW ?? Object.values(v).find(x => typeof x === 'string' && x)
    return typeof pick === 'string' ? pick : ''
  }
  return ''
}

interface Lang { label: string, value: string }

export async function languagesOf(session: DcsnSession): Promise<{ defaultLanguage: string, list: Lang[] }> {
  const j = (await cmsCall(session, 'GET', '/dcsn/settings/language')).json
  const o = isObj(j) ? j : {}
  const list = (Array.isArray(o.list) ? o.list : [])
    .filter(isObj)
    .map(l => ({ label: nameOf(l.label), value: String(l.value ?? '') }))
    .filter(l => l.value)
  return { defaultLanguage: String(o.defaultLanguage ?? ''), list }
}

export async function assertLang(session: DcsnSession, lang: string): Promise<void> {
  const { list } = await languagesOf(session)
  if (!list.some(l => l.value === lang)) {
    throw new ToolError(`語系「${lang.slice(0, 20)}」不在這個站台的語系清單裡。可用的語系：${list.map(l => l.value).join('、') || '（沒有）'}。`)
  }
}

type TypeEntry = { id: string, name: string }
type ContentTypes = Record<'single' | 'collection' | 'category', TypeEntry[]>

/** getcontentlist 可能是 {single:[],collection:[],category:[]}，也可能是帶 type 的陣列；兩種都吃。 */
function contentTypesOf(json: unknown): ContentTypes {
  const out: ContentTypes = { single: [], collection: [], category: [] }
  const add = (kind: keyof ContentTypes, v: unknown) => {
    if (!isObj(v)) return
    const id = String(v.id ?? '')
    if (id) out[kind].push({ id, name: nameOf(v.name) })
  }
  const kinds = ['single', 'collection', 'category'] as const
  if (Array.isArray(json)) {
    for (const v of json) {
      const t = isObj(v) ? String(v.type ?? v.section ?? '') : ''
      if ((kinds as readonly string[]).includes(t)) add(t as keyof ContentTypes, v)
    }
  } else if (isObj(json)) {
    for (const k of kinds) if (Array.isArray(json[k])) for (const v of json[k] as unknown[]) add(k, v)
  }
  return out
}

/**
 * 列表項目 article 的 title／slug。三種形狀都吃：
 * - { default: { title, slug }, … }（2026-12-11 SIT 實測 GET /dcsn/collection/{id} 的 contentList 就是這種）
 * - {blocks:[…]} 或 [block…]：key 為 default 的 block 裡 fields 的 value
 */
function defaultField(article: unknown, field: 'title' | 'slug'): unknown {
  if (isObj(article) && isObj(article.default)) return article.default[field]
  const blocks = Array.isArray(article) ? article : isObj(article) && Array.isArray(article.blocks) ? article.blocks : []
  const block = blocks.find(b => isObj(b) && b.key === 'default')
  const fields = isObj(block) && Array.isArray(block.fields) ? block.fields : []
  const f = fields.find(x => isObj(x) && x.key === field)
  return isObj(f) ? f.value : undefined
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** 列表項目的草稿 article（從沒發布過的項目只有這個）。 */
const draftArticleOf = (o: Record<string, unknown>) => (isObj(o.draft) ? o.draft.article : undefined)

/** 摘要：已發布的標題與 slug 優先，沒有才用草稿的；沒有草稿時後台不給 draft 這個 key。 */
export function summaryOf(it: unknown) {
  const o = isObj(it) ? it : {}
  const def = isObj(o.default) ? o.default : {}
  const title = nameOf(defaultField(o.article, 'title')) || nameOf(defaultField(draftArticleOf(o), 'title')) || nameOf(o.title ?? o.name ?? def.title)
  const slug = str(defaultField(o.article, 'slug')) || str(defaultField(draftArticleOf(o), 'slug')) || String(o.slug ?? def.slug ?? '')
  return {
    itemId: String(o.id ?? o._id ?? ''),
    title,
    slug,
    hasDraft: Boolean(o.draft ?? o.has_draft ?? o.hasDraft),
  }
}

/** slug 去重用：已發布與草稿的 slug 都算（草稿發布後也會占用）。 */
export function slugsOf(it: unknown): Set<string> {
  const o = isObj(it) ? it : {}
  const out = new Set<string>()
  for (const s of [str(defaultField(o.article, 'slug')), str(defaultField(draftArticleOf(o), 'slug')), summaryOf(o).slug]) if (s) out.add(s)
  return out
}

export function registerReadTools(server: McpServer, ctx: McpContext): void {
  server.registerTool('list_sites', {
    title: '列出站台',
    description: '列出可以管理的臘腸狗站台：站台代號（key）、名稱、環境（test 或 prod）、能不能寫入（writable）、目前是否打開、開到幾點。要操作任何站台前先呼叫這個。讀取任何站台都不用打開；writable 為 false 的正式站不能寫入、發布，要請 PM 到 console 打開（測試站常開）。',
    inputSchema: {},
    annotations: READ_ONLY,
  }, () => runTool(async () => ({
    sites: (await ctx.sites.list()).map(s => ({ key: s.key, name: s.name, env: s.env, open: s.open, writable: s.writable, openUntil: s.open ? s.enabledUntil : null })),
  })))

  server.registerTool('site_overview', {
    title: '站台概況',
    description: '取得站台的語系清單（寫入時語系只能用這裡列出的值）與內容類型清單（single 單頁、collection 集合、category 分類，各列 id 與名稱）。上稿前先呼叫。',
    inputSchema: { site: SITE },
    annotations: READ_ONLY,
  }, ({ site }) => runTool(async () => {
    const { session } = await ctx.sites.resolve(site, 'read')
    const languages = await languagesOf(session)
    const list = (await cmsCall(session, 'GET', '/dcsn/getcontentlist', { query: { type: 'all' } })).json
    return { languages, contentTypes: contentTypesOf(list) }
  }))

  server.registerTool('get_schema', {
    title: '讀取欄位結構',
    description: '讀取某個內容類型的欄位結構（schema）：有哪些欄位、哪些區塊（flexible block）可以用。寫入內容前一定要先讀。',
    inputSchema: { site: SITE, kind: KIND_ALL, id: z.string().min(1).describe('內容類型 id，由 site_overview 取得') },
    annotations: READ_ONLY,
  }, ({ site, kind, id }) => runTool(async () => {
    const { session } = await ctx.sites.resolve(site, 'read')
    return (await cmsCall(session, 'GET', `/dcsn/schema/${kind}/${enc(id)}`)).json
  }))

  server.registerTool('read_content', {
    title: '讀取內容',
    description: '讀取現有內容。single：回傳 article、aside、blocks、version，以及 draft（有未發布草稿才有）。collection 沒給 itemId：每次一頁 50 筆，回傳每筆的 itemId、標題、slug、是否有草稿，加上總筆數 total（後台沒給時為 null）與 hasMore；用 page 翻頁，一直翻到 hasMore 為 false 才算讀完。collection 有給 itemId：回傳那一筆的完整內容。lang 必須是 site_overview 列出的語系。',
    inputSchema: {
      site: SITE,
      kind: z.enum(['single', 'collection']).describe('single 單頁或 collection 集合'),
      id: z.string().min(1).describe('內容類型 id，由 site_overview 取得'),
      lang: z.string().min(1).describe('語系，必須是 site_overview 列出的值'),
      itemId: z.string().min(1).optional().describe('集合中某一筆的 itemId；不給就列出清單'),
      page: z.number().int().min(1).optional().describe('清單的頁碼，從 1 開始，預設 1'),
    },
    annotations: READ_ONLY,
  }, ({ site, kind, id, lang, itemId, page }) => runTool(async () => {
    const { session } = await ctx.sites.resolve(site, 'read')
    await assertLang(session, lang)
    if (kind === 'single') {
      const j = (await cmsCall(session, 'GET', `/dcsn/single/${enc(id)}`, { query: { lang } })).json
      const o = isObj(j) ? j : {}
      return { article: o.article, aside: o.aside, blocks: o.blocks, version: o.version, draft: o.draft ?? null }
    }
    if (itemId) return (await cmsCall(session, 'GET', `/dcsn/collection/${enc(id)}/${enc(itemId)}`, { query: { lang } })).json
    const p = page ?? 1
    const j = (await cmsCall(session, 'GET', `/dcsn/collection/${enc(id)}`, { query: { page: p, limit: PAGE_SIZE, lang } })).json
    const data = isObj(j) && isObj(j.data) ? j.data : isObj(j) ? j : {}
    const rows = Array.isArray(data.contentList) ? data.contentList : []
    const rawTotal = data.total ?? data.totalCount ?? (isObj(j) ? j.total : undefined)
    const total = typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= 0 ? rawTotal : null
    return {
      page: p,
      pageSize: PAGE_SIZE,
      total,
      hasMore: total === null ? rows.length === PAGE_SIZE : p * PAGE_SIZE < total,
      items: rows.map(summaryOf),
    }
  }))

  server.registerTool('list_media', {
    title: '列出媒體庫',
    description: '列出媒體庫的檔案（每頁 20 筆）：_id、檔名 name、路徑 path、替代文字 alt。要在內容裡放圖片時，從這裡挑。',
    inputSchema: { site: SITE, page: z.number().int().min(1).optional().describe('頁碼，從 1 開始，預設 1') },
    annotations: READ_ONLY,
  }, ({ site, page }) => runTool(async () => {
    const { session } = await ctx.sites.resolve(site, 'read')
    const p = page ?? 1
    const j = (await cmsCall(session, 'GET', '/dcsn/media', { query: { page: p, limit: MEDIA_LIMIT } })).json
    const o = isObj(j) ? j : {}
    const rows = Array.isArray(o.metaList) ? o.metaList : []
    return {
      page: p,
      total: o.total ?? rows.length,
      totalPages: o.totalPages ?? 1,
      items: rows.filter(isObj).map(m => ({ _id: m._id, name: m.name, path: m.path, alt: m.alt })),
    }
  }))

  server.registerTool('list_categories', {
    title: '列出分類選項',
    description: '列出某個分類維度（categoryId）在某個集合（collection）底下的分類樹，寫入集合內容的分類欄位時要用。lang 必須是 site_overview 列出的語系。',
    inputSchema: {
      site: SITE,
      categoryId: z.string().min(1).describe('分類 id，由 site_overview 的 category 清單取得'),
      collection: z.string().min(1).describe('集合 id'),
      lang: z.string().min(1).describe('語系，必須是 site_overview 列出的值'),
    },
    annotations: READ_ONLY,
  }, ({ site, categoryId, collection, lang }) => runTool(async () => {
    const { session } = await ctx.sites.resolve(site, 'read')
    await assertLang(session, lang)
    return (await cmsCall(session, 'GET', `/dcsn/category/${enc(categoryId)}/${enc(collection)}/tree`, { query: { lang } })).json
  }))
}

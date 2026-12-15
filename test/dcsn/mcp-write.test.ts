process.env.TOOLS_ALLOW_PRIVATE = '1'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { forgetRelationMode } from '../../layers/dcsn/server/utils/content'
import { buildMcpContext } from '../../layers/dcsn/server/utils/mcp/context'
import { buildMcpServer } from '../../layers/dcsn/server/utils/mcp/server'
import { encryptSecret } from '../../layers/dcsn/server/utils/secret'
import { dropDcsnSession } from '../../layers/dcsn/server/utils/session'
import type { DcsnDeps } from '../../layers/dcsn/server/utils/deps'
import { startFakeDcsn, type FakeDcsn } from './fakeDcsn'
import { memDraftMarkRepo, memSiteRepo, memSnapshotRepo } from './memRepo'

const KEY = 'k'.repeat(32)
const PW = 'pw-secret-9876'
const SECRET_BODY = '機密內文-不可進操作紀錄-XYZ'
let fake: FakeDcsn
const repo = memSiteRepo()
let marks = memDraftMarkRepo()
let snapshots = memSnapshotRepo()
let audit = vi.fn(async () => {})

const article = (text: string, slug?: string) => [
  { key: 'default', fields: [{ key: 'title', value: text }, ...(slug ? [{ key: 'slug', value: slug }] : [])] },
]
const homeKey = 'home/zh-TW'
// single 的 GET 沒有頂層 translation_id（endpoints.md「Single page 寫入流程」：{article, aside, blocks, version, draft?, language_relation?}）；預設不帶 language_relation
const freshHome = () => ({ article: article('舊首頁'), aside: [], blocks: [], version: 7, draft: null })

beforeAll(async () => {
  fake = await startFakeDcsn({
    users: { dev: { password: PW, role: 'developer' } },
    languages: { defaultLanguage: 'zh-TW', list: [{ label: '繁體中文', value: 'zh-TW' }, { label: 'English', value: 'en_US' }] },
    singles: {},
    collections: {},
  })
  await repo.insert({ key: 'site-a', name: '站 A', env: 'test', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(PW, KEY), enabledUntil: new Date(Date.now() + 3600_000), createdBy: { sub: 'u', name: 'U' } })
  await repo.insert({ key: 'site-closed', name: '關著', env: 'prod', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(PW, KEY), enabledUntil: null, createdBy: { sub: 'u', name: 'U' } })
})
afterAll(() => fake.close())

let client: Client
async function connect(sub = 'u1', name = 'PM 小明'): Promise<void> {
  const deps = { repo, key: KEY, ip: '1.2.3.4', actor: { sub, name }, audit, ensureAuditStore: async () => {}, marks, snapshots } as unknown as DcsnDeps
  const server = buildMcpServer(buildMcpContext(deps, { sub, name }))
  const [a, b] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 't', version: '1' })
  await Promise.all([server.connect(a), client.connect(b)])
}
beforeEach(async () => {
  for (const r of repo.rows) { dropDcsnSession(r.id); forgetRelationMode(r.id) }
  marks = memDraftMarkRepo()
  snapshots = memSnapshotRepo()
  audit = vi.fn(async () => {})
  fake.state.singles = { [homeKey]: freshHome() }
  fake.state.collections = { news: [] }
  fake.state.relationMode = 'translation_id'
  fake.state.conflictOnce = 0
  fake.state.createLog = []
  fake.state.createDelayMs = 0
  fake.state.afterSave = undefined
  fake.state.afterReview = undefined
  fake.state.onConflict = undefined
  fake.calls.length = 0
  await connect()
})
afterEach(() => client.close())

const call = (name: string, args: Record<string, unknown>) =>
  client.callTool({ name, arguments: args }) as Promise<{ isError?: boolean, content: { type: string, text: string }[] }>
const json = (r: Awaited<ReturnType<typeof call>>) => JSON.parse(r.content[0]!.text)
const posts = (pathPart: string) => fake.calls.filter(c => c.method === 'POST' && c.path.includes(pathPart) && c.path !== '/dcsn/login')
const home = () => fake.state.singles[homeKey] as { version: number, draft: { article: unknown } | null, article: unknown }
const writeHome = (text = '新首頁', extra: Record<string, unknown> = {}) =>
  call('write_single_draft', { site: 'site-a', id: 'home', lang: 'zh-TW', content: { article: article(text), aside: [] }, ...extra })

describe('MCP 寫入工具', () => {
  it('註冊三個寫入工具；都不是唯讀，publish 標為破壞性、非冪等；說明是中文', async () => {
    const { tools } = await client.listTools()
    const by = Object.fromEntries(tools.map(t => [t.name, t]))
    for (const n of ['write_single_draft', 'save_collection_item', 'publish']) {
      expect(by[n]).toBeDefined()
      expect(by[n]!.annotations?.readOnlyHint).toBeFalsy()
      expect(by[n]!.description).toMatch(/[一-鿿]/)
    }
    expect(by.publish!.annotations).toMatchObject({ destructiveHint: true, idempotentHint: false })
    expect(by.publish!.description).toContain('明確同意')
  })

  it('沒有草稿 → 直接寫成草稿，存快照（before 是寫入前內容）、記指紋與操作紀錄', async () => {
    const out = json(await writeHome())
    expect(out).toMatchObject({ written: true, published: false, version: 8 })
    expect(home().draft).toMatchObject({ article: article('新首頁') })
    expect(snapshots.rows).toHaveLength(1)
    expect(snapshots.rows[0]).toMatchObject({ action: 'write', kind: 'single', contentId: 'home', lang: 'zh-TW', afterVersion: 8, actor: { sub: 'u1', name: 'PM 小明' } })
    expect((snapshots.rows[0]!.before as { article: unknown }).article).toEqual(article('舊首頁'))
    expect(out.snapshotId).toBe(snapshots.rows[0]!.id)
    expect(marks.rows).toHaveLength(1)
  })

  it('草稿摘要只取欄位填的值：不含下拉選項、flexible 範本、post_meta 等集合設定（SIT 形狀）', async () => {
    const f = (key: string, value: unknown, extra: Record<string, unknown> = {}) => ({ key, value, label: { 'zh-TW': key }, ...extra })
    const variant = { key: 'caption_block', title: { 'zh-TW': '圖說' }, fields: [f('theme', 'white', { type: 'dropdown', options: [{ label: '白', value: 'white' }, { label: '淺綠', value: 'light_green' }] })] }
    Object.assign(home(), { draft: {
      article: [
        { key: 'default', fields: [f('title', '別人的標題'), f('slug', 'other-slug')] },
        { key: 'page_blocks', fields: [f('blocks', [{ key: 'editor_block_1', fields: [f('content', '<p>內文第一段</p>')] }], { type: 'flexible', flexible: [variant] })] },
      ],
      aside: [
        { key: 'post_meta', fields: [f('id', 'esg_test'), f('name', { 'zh-TW': '內容頁', en_US: 'Content pages' }), f('prefix', 'https://example.com')] },
        { key: 'post_status', fields: [f('date_created', null), f('author', 'developer', { type: 'dropdown', options: [] })] },
        { key: 'seo', fields: [f('og_title', 'SEO 標題'), f('og_image', [])] },
      ],
      language: 'zh-TW',
      visible: true,
    } })
    const out = json(await writeHome())
    expect(out.reason).toBe('foreign_draft')
    expect(out.draft.preview).toBe('別人的標題 other-slug 內文第一段 SEO 標題')
    expect(out.draft.lastModified).toBeNull()
  })

  it('有別人的草稿且沒帶 overwrite_draft → 不寫入，回傳草稿摘要', async () => {
    Object.assign(home(), { draft: { article: [{ key: 'default', fields: [{ key: 'title', value: `<p>別人寫的標題</p>${'長'.repeat(300)}` }] }], aside: [], updated_at: '2026-12-01T10:00:00Z' } })
    const out = json(await writeHome())
    expect(out).toMatchObject({ written: false, reason: 'foreign_draft' })
    expect(out.draft.lastModified).toBe('2026-12-01T10:00:00Z')
    expect(out.draft.preview.startsWith('別人寫的標題')).toBe(true)
    expect(out.draft.preview.length).toBeLessThanOrEqual(200)
    expect(posts('/dcsn/single')).toHaveLength(0)
    expect(snapshots.rows).toHaveLength(0)
    expect(audit).not.toHaveBeenCalled()
  })

  it('帶 overwrite_draft → 寫入並存快照（before 含被覆蓋的草稿）', async () => {
    Object.assign(home(), { draft: { article: article('別人的草稿'), aside: [] } })
    const out = json(await writeHome('我的版本', { overwrite_draft: true }))
    expect(out.written).toBe(true)
    expect(home().draft).toMatchObject({ article: article('我的版本') })
    expect((snapshots.rows[0]!.before as { draft: { article: unknown } }).draft.article).toEqual(article('別人的草稿'))
  })

  it('同一位 PM 連續寫兩次 → 第二次不擋；之後別人在後台改了 → 擋；換另一位 PM → 擋', async () => {
    expect(json(await writeHome('v1')).written).toBe(true)
    expect(json(await writeHome('v2')).written).toBe(true)
    expect(snapshots.rows).toHaveLength(2)
    await client.close()
    await connect('u2', '別的 PM')
    expect(json(await writeHome('v3')).written).toBe(false)
    await client.close()
    await connect()
    home().draft = { article: article('後台手改'), aside: [] }
    home().version += 1
    expect(json(await writeHome('v4')).written).toBe(false)
  })

  it('後台存草稿時合併完整 schema（SIT 實測）→ 同一位 PM 連續寫入不擋；新增後馬上改也不擋', async () => {
    // 模擬 SIT：補上沒送的區塊、空字串存成 null、多 language／visible
    fake.state.afterSave = (i: { draft: { article: unknown[], aside: unknown } }) => {
      i.draft = { ...i.draft, article: [...i.draft.article, { key: 'page_blocks', fields: [{ key: 'blocks', value: [] }] }], aside: [{ key: 'post_status', fields: [{ key: 'date_created', value: null }] }], language: 'zh-TW', visible: true } as never
    }
    const aside = [{ key: 'post_status', fields: [{ key: 'date_created', value: '' }] }]
    const w = (text: string) => call('write_single_draft', { site: 'site-a', id: 'home', lang: 'zh-TW', content: { article: article(text), aside } })
    expect(json(await w('v1')).written).toBe(true)
    expect(json(await w('v2')).written).toBe(true)
    fake.state.collections = { news: [] }
    const created = json(await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: { article: article('新', 'fresh'), aside } }))
    expect(created.written).toBe(true)
    const again = json(await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', itemId: created.itemId, content: { article: article('新 v2', 'fresh'), aside } }))
    expect(again.written).toBe(true)
  })

  it('409 → 重新 GET 後只重送一次', async () => {
    fake.state.conflictOnce = 1
    const out = json(await writeHome())
    expect(out.written).toBe(true)
    expect(posts('/dcsn/single')).toHaveLength(2)
    expect(posts('/dcsn/single').map(c => (c.body as { version: number }).version)).toEqual([7, 8])
    expect(fake.calls.filter(c => c.method === 'GET' && c.path === '/dcsn/single/home')).toHaveLength(3)
    expect(snapshots.rows).toHaveLength(2) // 重新讀到的內容不同，再存一份
    expect(snapshots.rows[1]!.afterVersion).toBe(out.version)
  })

  it('一直 409 → 只送兩次就回報版本衝突，不寫入', async () => {
    fake.state.conflictOnce = 5
    const r = await writeHome()
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toContain('版本衝突')
    expect(posts('/dcsn/single')).toHaveLength(2)
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'dcsn.content.write', result: 'error', errorCode: 'tool_error' }))
  })

  it('新增：slug 撞到 → 自動加 -2；回傳 itemId、實際 slug、尚未發布', async () => {
    fake.state.collections = { news: [{ id: 'n1', slug: 'hello', article: article('舊', 'hello') }] }
    const r = await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: { article: article('新文章', 'hello'), aside: [] } })
    const out = json(r)
    expect(out).toMatchObject({ written: true, slug: 'hello-2', slugAdjusted: true, published: false })
    expect(out.itemId).toEqual(expect.any(String))
    const item = (fake.state.collections.news as { id: string, draft: { article: unknown } | null }[]).find(i => i.id === out.itemId)!
    expect(JSON.stringify(item.draft)).toContain('hello-2')
    expect(snapshots.rows[0]).toMatchObject({ action: 'create', before: null, itemId: out.itemId, kind: 'collection' })
    expect(snapshots.rows[0]!.afterVersion).toBe(out.version)
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'dcsn.content.create', result: 'ok' }))
  })

  it('新增：SIT 形狀的列表（article.default、只有草稿的 draft.article.default）也收得到 slug', async () => {
    fake.state.collections = { news: [
      { _id: 'p1', article: { default: { title: '已發布', slug: 'taken' } } },
      { _id: 'd1', draft: { article: { default: { title: '草稿', slug: 'taken-2' } } } },
    ] }
    const out = json(await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: { article: article('x', 'taken'), aside: [] } }))
    expect(out.slug).toBe('taken-3')
  })

  it('新增：要翻完整個列表收集 slug（第二頁的也算）', async () => {
    fake.state.collections = { news: Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, slug: i === 55 ? 'dup' : `s-${i}` })) }
    const out = json(await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: { article: article('x', 'dup'), aside: [] } }))
    expect(out.slug).toBe('dup-2')
  })

  it('新增：沒有 slug → 不呼叫 create，回報要補 slug', async () => {
    const r = await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: { article: article('沒 slug'), aside: [] } })
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toContain('slug')
    expect(posts('/create')).toHaveLength(0)
  })

  describe('簡寫 { 區塊key: { 欄位key: 值 } }（2026-12-15 SIT：AI 常這樣送）', () => {
    const schemaArticle = [
      { key: 'body', fields: [{ key: 'description', type: 'wysiwyg' }] },
      { key: 'default', fields: [{ key: 'title', value: '' }, { key: 'slug', value: '' }] },
    ]
    const schemaAside = [{ key: 'seo', fields: [{ key: 'og_title', value: '' }, { key: 'og_image', value: [] }] }]
    beforeEach(() => { fake.state.schemas = { 'collection/news': { article: schemaArticle, aside: schemaAside } } })

    it('新增：照 schema 展開成區塊陣列，沒提到的欄位用 schema 的預設；aside 給 {} 也展開', async () => {
      const out = json(await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: {
        article: { default: { title: '簡寫標題', slug: 'simple' }, body: { description: '<p>內文</p>' } }, aside: {},
      } }))
      expect(out).toMatchObject({ written: true, slug: 'simple' })
      const body = posts('/dcsn/collection/news/' + out.itemId)[0]!.body as { article: unknown[], aside: unknown[] }
      expect(body.article).toEqual([
        { key: 'body', fields: [{ key: 'description', type: 'wysiwyg', value: '<p>內文</p>' }] },
        { key: 'default', fields: [{ key: 'title', value: '簡寫標題' }, { key: 'slug', value: 'simple' }] },
      ])
      expect(body.aside).toEqual(schemaAside)
    })

    it('改既有：只改提到的欄位，其他保留現在的內容；分類簡寫取代原本的分類', async () => {
      const cur = [{ key: 'default', fields: [{ key: 'title', value: '舊標題' }, { key: 'slug', value: 'keep-me' }] }]
      fake.state.collections = { news: [{ id: 'n1', version: 3, language: 'zh-TW', translation_id: 't1', article: cur, aside: [
        { key: 'seo', fields: [{ key: 'og_title', value: '舊 SEO' }] }, { category_news_cat: { selected: ['old'] } },
      ], draft: null }] }
      json(await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', itemId: 'n1', content: {
        article: { default: { title: '新標題' } }, aside: { category_news_cat: { selected: ['c2'] } },
      } }))
      const body = posts('/dcsn/collection/news/n1')[0]!.body as { article: unknown[], aside: unknown[] }
      expect(body.article).toEqual([{ key: 'default', fields: [{ key: 'title', value: '新標題' }, { key: 'slug', value: 'keep-me' }] }])
      expect(body.aside).toEqual([
        { key: 'seo', fields: [{ key: 'og_title', value: '舊 SEO' }] },
        expect.objectContaining({ key: 'category_news_cat', fields: [expect.objectContaining({ value: ['c2'] })] }),
      ])
    })

    it('沒有的區塊或欄位 → 報錯並列出可用的，不呼叫 create', async () => {
      const r1 = await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: { article: { default: { slug: 'x' }, hero: { t: 1 } }, aside: {} } })
      expect(r1.isError).toBe(true)
      expect(r1.content[0]!.text).toContain('沒有「hero」區塊')
      expect(r1.content[0]!.text).toContain('body、default')
      const r2 = await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: { article: { default: { slug: 'x', subtitle: 'y' } }, aside: {} } })
      expect(r2.content[0]!.text).toContain('沒有欄位：subtitle')
      expect(posts('/create')).toHaveLength(0)
    })

    it('簡寫沒給 slug → 錯誤訊息示範怎麼寫', async () => {
      const r = await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: { article: { default: { title: '沒 slug' } }, aside: {} } })
      expect(r.isError).toBe(true)
      expect(r.content[0]!.text).toContain('article: { default: { title')
    })
  })

  it('同站並行新增會依序執行（create 的時間區間不重疊），slug 不重複', async () => {
    fake.state.createDelayMs = 25
    const rs = await Promise.all([1, 2, 3].map(() =>
      call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: { article: article('同名', 'same'), aside: [] } })))
    expect(rs.map(r => json(r).slug).sort()).toEqual(['same', 'same-2', 'same-3'])
    const log = (fake.state.createLog as { start: number, end: number }[]).slice().sort((a, b) => a.start - b.start)
    expect(log).toHaveLength(3)
    for (let i = 1; i < log.length; i++) expect(log[i]!.start).toBeGreaterThanOrEqual(log[i - 1]!.end)
  })

  it('改既有集合項目：分類簡寫轉完整區塊、帶 translation_id 與 version；草稿守門同 single', async () => {
    fake.state.collections = { news: [{ id: 'n1', version: 3, language: 'zh-TW', translation_id: 'tr-n1', language_relation: null, article: article('舊', 'a'), aside: [], draft: null }] }
    const out = json(await call('save_collection_item', {
      site: 'site-a', id: 'news', lang: 'zh-TW', itemId: 'n1',
      content: { article: article('改', 'a'), aside: [{ category_news_cat: { selected: ['c1'] } }] },
    }))
    expect(out).toMatchObject({ written: true, itemId: 'n1', published: false })
    const body = posts('/dcsn/collection/news/n1')[0]!.body as Record<string, unknown>
    expect(body).toMatchObject({ version: 3, translation_id: 'tr-n1', language: 'zh-TW' })
    expect('language_relation' in body).toBe(false)
    expect(body.aside).toEqual([expect.objectContaining({ key: 'category_news_cat', categoryId: 'news_cat', fields: [expect.objectContaining({ type: 'category', value: ['c1'], collectionType: 'news' })] })])
    // 之後別人改過 → 擋
    const item = (fake.state.collections.news as { draft: unknown, version: number }[])[0]!
    item.draft = { article: article('別人'), aside: [] }
    const again = json(await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', itemId: 'n1', content: { article: article('再改', 'a'), aside: [] } }))
    expect(again.written).toBe(false)
  })

  it('舊版站台（要求 language_relation）→ 先試 translation_id 被拒，自動改用 language_relation 並記住', async () => {
    fake.state.relationMode = 'language_relation'
    fake.state.collections = { news: [{ id: 'n1', version: 3, language: 'zh-TW', translation_id: 'tr-n1', language_relation: null, article: article('舊', 'a'), aside: [], draft: null }] }
    const args = { site: 'site-a', id: 'news', lang: 'zh-TW', itemId: 'n1', content: { article: article('改', 'a'), aside: [] } }
    expect(json(await call('save_collection_item', args)).written).toBe(true)
    const first = posts('/dcsn/collection/news/n1')
    expect(first).toHaveLength(2)
    expect((first[1]!.body as Record<string, unknown>).language_relation).toEqual({})
    expect('translation_id' in (first[1]!.body as object)).toBe(false)
    fake.calls.length = 0
    expect(json(await call('save_collection_item', args)).written).toBe(true) // 同一個 PM 的草稿，不擋
    expect(posts('/dcsn/collection/news/n1')).toHaveLength(1) // 記住了，不用再試錯
  })

  it('新版站台寫 single：body 不含 language_relation 與 translation_id（single 的 GET 沒有可靠的版本提示）', async () => {
    const out = json(await writeHome())
    expect(out.written).toBe(true)
    const body = posts('/dcsn/single/home')[0]!.body as Record<string, unknown>
    expect(posts('/dcsn/single/home')).toHaveLength(1)
    expect('language_relation' in body).toBe(false)
    expect('translation_id' in body).toBe(false)
    expect(body).toMatchObject({ version: 7, language: 'zh-TW' })
  })

  it('single：GET 有 language_relation map → 原樣帶回、不含 translation_id、只 POST 一次、visible 照 docs 帶 true', async () => {
    fake.state.relationMode = 'language_relation'
    Object.assign(home(), { language_relation: { en_US: 'home-en' } })
    expect(json(await writeHome()).written).toBe(true)
    expect(posts('/dcsn/single/home')).toHaveLength(1)
    const body = posts('/dcsn/single/home')[0]!.body as Record<string, unknown>
    expect(body.language_relation).toEqual({ en_US: 'home-en' })
    expect('translation_id' in body).toBe(false)
    expect(body.visible).toBe(true)
  })

  it('single：GET 的 language_relation 是 null 或缺欄位 → body 不含 language_relation；GET 有 visible 就沿用', async () => {
    Object.assign(home(), { language_relation: null, visible: false })
    expect(json(await writeHome('a')).written).toBe(true)
    let body = posts('/dcsn/single/home')[0]!.body as Record<string, unknown>
    expect('language_relation' in body).toBe(false)
    expect('translation_id' in body).toBe(false)
    expect(body.visible).toBe(false)
    delete (home() as Record<string, unknown>).language_relation
    fake.calls.length = 0
    expect(json(await writeHome('b')).written).toBe(true)
    body = posts('/dcsn/single/home')[0]!.body as Record<string, unknown>
    expect('language_relation' in body).toBe(false)
    expect(posts('/dcsn/single/home')).toHaveLength(1)
  })

  it('每次寫入都記操作紀錄，changes 不含內容全文', async () => {
    await writeHome(SECRET_BODY)
    await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', content: { article: article(SECRET_BODY, 'secret-slug'), aside: [] } })
    await call('publish', { site: 'site-a', kind: 'single', id: 'home', lang: 'zh-TW' })
    const actions = audit.mock.calls.map(c => (c as unknown as [{ action: string }])[0].action)
    expect(actions).toEqual(['dcsn.content.write', 'dcsn.content.create', 'dcsn.content.publish'])
    for (const [input] of audit.mock.calls as unknown as [Record<string, unknown>][]) {
      expect(input).toMatchObject({ module: 'dcsn', result: 'ok', actor: { sub: 'u1', name: 'PM 小明' }, ip: '1.2.3.4' })
      expect(JSON.stringify(input)).not.toContain(SECRET_BODY)
      expect(JSON.stringify(input)).not.toContain(PW)
    }
    expect((audit.mock.calls[0] as unknown as [{ target: string }])[0].target).toBe('site-a/single/home/zh-TW')
  })

  it('操作紀錄資料庫不可用 → 不寫入', async () => {
    await client.close()
    const deps = { repo, key: KEY, ip: '1', actor: { sub: 'u1', name: 'x' }, audit, ensureAuditStore: async () => { throw new Error('down') }, marks, snapshots } as unknown as DcsnDeps
    const server = buildMcpServer(buildMcpContext(deps, { sub: 'u1', name: 'x' }))
    const [a, b] = InMemoryTransport.createLinkedPair()
    client = new Client({ name: 't', version: '1' })
    await Promise.all([server.connect(a), client.connect(b)])
    const r = await writeHome()
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toContain('操作紀錄')
    expect(posts('/dcsn/single')).toHaveLength(0)
    expect(snapshots.rows).toHaveLength(0)
  })

  it('發布：存快照（action publish）、呼叫 review、草稿清空、指紋清掉', async () => {
    await writeHome('要發布的內容')
    const out = json(await call('publish', { site: 'site-a', kind: 'single', id: 'home', lang: 'zh-TW' }))
    expect(out).toMatchObject({ published: true })
    expect(home().draft).toBeNull()
    expect(home().article).toEqual(article('要發布的內容'))
    expect(posts('/dcsn/review/single/home')).toHaveLength(1)
    expect((posts('/dcsn/review/single/home')[0]!.body as { version: number }).version).toBe(8)
    expect(snapshots.rows.map(s => s.action)).toEqual(['write', 'publish'])
    expect((snapshots.rows[1]!.before as { draft: unknown }).draft).not.toBeNull()
    expect(snapshots.rows[1]!.afterVersion).toBe(out.version)
    expect(marks.rows).toHaveLength(0)
  })

  it('發布集合項目要帶 itemId；沒有草稿就回報、不呼叫 review', async () => {
    const noItem = await call('publish', { site: 'site-a', kind: 'collection', id: 'news', lang: 'zh-TW' })
    expect(noItem.isError).toBe(true)
    const none = await call('publish', { site: 'site-a', kind: 'single', id: 'home', lang: 'zh-TW' })
    expect(none.isError).toBe(true)
    expect(none.content[0]!.text).toContain('沒有未發布的草稿')
    expect(posts('/dcsn/review')).toHaveLength(0)
  })

  it('站台沒打開、語系不在清單、路徑含不允許字元 → 都不會寫入', async () => {
    const closed = await call('write_single_draft', { site: 'site-closed', id: 'home', lang: 'zh-TW', content: { article: [], aside: [] } })
    expect(closed.isError).toBe(true)
    expect(closed.content[0]!.text).toContain('沒有打開')
    // 被擋下的寫入也留一筆操作紀錄（不含內容）
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'dcsn.site.write_blocked', target: 'site-closed', result: 'error', errorCode: 'site_closed', actor: { sub: 'u1', name: 'PM 小明' } }))
    const badLang = await writeHome('x', {}).then(() => call('write_single_draft', { site: 'site-a', id: 'home', lang: 'zh-tw', content: { article: [], aside: [] } }))
    expect(badLang.isError).toBe(true)
    fake.calls.length = 0
    const badPath = await call('write_single_draft', { site: 'site-a', id: '../etc', lang: 'zh-TW', content: { article: [], aside: [] } })
    expect(badPath.isError).toBe(true)
    expect(fake.calls.some(c => c.path.includes('etc'))).toBe(false)
  })

  it('id 裡的特殊字元會被編碼（空白不會破壞路徑）', async () => {
    fake.state.singles = { 'my page/zh-TW': freshHome() }
    const out = json(await call('write_single_draft', { site: 'site-a', id: 'my page', lang: 'zh-TW', content: { article: article('x'), aside: [] } }))
    expect(out.written).toBe(true)
    expect(posts('/dcsn/single/my%20page')).toHaveLength(1)
  })

  it('發布集合項目：GET 回來的分類簡寫會轉成完整區塊再送 review（不然分類被洗掉）', async () => {
    fake.state.collections = { news: [{ id: 'n1', version: 3, language: 'zh-TW', translation_id: 'tr-n1', language_relation: null, article: article('舊', 'a'), aside: [], draft: null }] }
    await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', itemId: 'n1', content: { article: article('改', 'a'), aside: [{ category_news_cat: { selected: ['c1'] } }] } })
    const got = await client.callTool({ name: 'read_content', arguments: { site: 'site-a', kind: 'collection', id: 'news', lang: 'zh-TW', itemId: 'n1' } }) as { content: { text: string }[] }
    expect(JSON.parse(got.content[0]!.text).draft.aside).toEqual([{ category_news_cat: { selected: ['c1'] } }]) // fake 的 GET 是簡寫
    const out = json(await call('publish', { site: 'site-a', kind: 'collection', id: 'news', lang: 'zh-TW', itemId: 'n1' }))
    expect(out.published).toBe(true)
    const body = posts('/dcsn/review/collection/news/n1')[0]!.body as { aside: unknown[] }
    expect(body.aside).toEqual([expect.objectContaining({ key: 'category_news_cat', categoryId: 'news_cat', fields: [expect.objectContaining({ type: 'category', value: ['c1'], collectionType: 'news' })] })])
  })

  it('舊版站台、模式還沒記住時直接發布：body 帶 language_relation，不帶 translation_id', async () => {
    fake.state.relationMode = 'language_relation'
    fake.state.collections = { news: [{ id: 'n1', version: 3, language: 'zh-TW', language_relation: { en_US: 'x' }, article: article('舊', 'a'), aside: [], draft: null }] }
    await call('save_collection_item', { site: 'site-a', id: 'news', lang: 'zh-TW', itemId: 'n1', content: { article: article('改', 'a'), aside: [] } })
    forgetRelationMode(repo.rows[0]!.id)
    fake.calls.length = 0
    const out = json(await call('publish', { site: 'site-a', kind: 'collection', id: 'news', lang: 'zh-TW', itemId: 'n1' }))
    expect(out.published).toBe(true)
    const reviews = posts('/dcsn/review/collection/news/n1')
    expect(reviews).toHaveLength(1)
    expect((reviews[0]!.body as Record<string, unknown>).language_relation).toEqual({ en_US: 'x' })
    expect('translation_id' in (reviews[0]!.body as object)).toBe(false)
  })

  it('寫入完到再 GET 之間別人存了草稿 → 不記成自己的，下次不帶 overwrite_draft 會被擋', async () => {
    fake.state.afterSave = (item: { draft: unknown, version: number }) => {
      fake.state.afterSave = undefined
      item.draft = { article: article('搶先存的別人版本'), aside: [] }
      item.version += 1
    }
    expect(json(await writeHome('我的版本')).written).toBe(true)
    expect(marks.rows).toHaveLength(0)
    expect(json(await writeHome('再寫一次')).written).toBe(false)
  })

  it('發布別人的草稿：沒帶 publish_foreign_draft 被擋並回草稿摘要；帶了才發布', async () => {
    await writeHome('別人的草稿')
    await client.close()
    await connect('u2', '另一位 PM')
    const blocked = json(await call('publish', { site: 'site-a', kind: 'single', id: 'home', lang: 'zh-TW' }))
    expect(blocked).toMatchObject({ published: false, reason: 'foreign_draft' })
    expect(blocked.draft.preview).toContain('別人的草稿')
    expect(posts('/dcsn/review')).toHaveLength(0)
    expect(snapshots.rows.filter(x => x.action === 'publish')).toHaveLength(0)
    const ok = json(await call('publish', { site: 'site-a', kind: 'single', id: 'home', lang: 'zh-TW', publish_foreign_draft: true }))
    expect(ok.published).toBe(true)
    expect(posts('/dcsn/review/single/home')).toHaveLength(1)
  })

  it('發布時 409，重新讀到草稿被換掉 → 中止，不發布 PM 沒看過的內容', async () => {
    await writeHome('我看過的草稿')
    fake.state.conflictOnce = 1
    fake.state.onConflict = (item: { draft: unknown }) => { item.draft = { article: article('沒人看過的新草稿'), aside: [] } }
    const r = await call('publish', { site: 'site-a', kind: 'single', id: 'home', lang: 'zh-TW' })
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toContain('沒有發布')
    expect(posts('/dcsn/review/single/home')).toHaveLength(1) // 只有第一次（被 409）
    expect(home().draft).not.toBeNull()
  })

  it('發布成功後、再 GET 之前有人存了草稿 → 不記成自己的；下次寫入不帶 overwrite 會被擋', async () => {
    await writeHome('要發布的')
    fake.state.afterReview = (item: { draft: unknown, version: number }) => {
      fake.state.afterReview = undefined
      item.draft = { article: article('發布後被搶先存的別人草稿'), aside: [] }
      item.version += 1
    }
    expect(json(await call('publish', { site: 'site-a', kind: 'single', id: 'home', lang: 'zh-TW' })).published).toBe(true)
    expect(marks.rows).toHaveLength(0)
    expect(json(await writeHome('再寫')).written).toBe(false)
    const again = json(await call('publish', { site: 'site-a', kind: 'single', id: 'home', lang: 'zh-TW' }))
    expect(again).toMatchObject({ published: false, reason: 'foreign_draft' })
  })
})

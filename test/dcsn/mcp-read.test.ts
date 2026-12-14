process.env.TOOLS_ALLOW_PRIVATE = '1'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { buildMcpContext } from '../../layers/dcsn/server/utils/mcp/context'
import { buildMcpServer } from '../../layers/dcsn/server/utils/mcp/server'
import { slugsOf, summaryOf } from '../../layers/dcsn/server/utils/mcp/tools/read'
import { encryptSecret } from '../../layers/dcsn/server/utils/secret'
import { dropDcsnSession } from '../../layers/dcsn/server/utils/session'
import type { SitesDeps } from '../../layers/dcsn/server/utils/sites'
import type { DcsnDeps } from '../../layers/dcsn/server/utils/deps'
import { startFakeDcsn, type FakeDcsn } from './fakeDcsn'
import { memSiteRepo } from './memRepo'

const KEY = 'k'.repeat(32)
const PW = 'pw-secret-9876'
let fake: FakeDcsn
const repo = memSiteRepo()

const items = Array.from({ length: 120 }, (_, i) => ({ id: `n${i + 1}`, title: { 'zh-TW': `消息 ${i + 1}` }, slug: `news-${i + 1}`, draft: i === 0 ? { version: 1 } : null }))

beforeAll(async () => {
  fake = await startFakeDcsn({
    users: { dev: { password: PW, role: 'developer' } },
    languages: { defaultLanguage: 'zh-TW', list: [{ label: '繁體中文', value: 'zh-TW' }, { label: 'English', value: 'en_US' }] },
    contentList: { single: [{ id: 'home', name: { 'zh-TW': '首頁' } }], collection: [{ id: 'news', name: '最新消息' }], category: [{ id: 'news_cat', name: { 'zh-TW': '消息分類' } }] },
    schemas: { 'single/home': { article: [{ key: 'hero' }], aside: [], blocks: [] } },
    singles: { 'home/zh-TW': { article: [{ key: 'a' }], aside: [], blocks: [], version: 7, draft: null } },
    collections: {
      news: items,
      docs: [
        { id: 'd1', article: { blocks: [{ key: 'default', fields: [{ key: 'title', value: '字典形狀標題' }, { key: 'slug', value: 'dict-slug' }] }] }, draft: null },
        { id: 'd2', article: [{ key: 'other', fields: [] }, { key: 'default', fields: [{ key: 'slug', value: 'arr-slug' }, { key: 'title', value: '陣列形狀標題' }] }], draft: { v: 1 } },
      ],
      exact: Array.from({ length: 50 }, (_, i) => ({ id: `e${i}`, title: `E${i}`, slug: `e-${i}` })),
    },
    media: Array.from({ length: 25 }, (_, i) => ({ _id: `m${i}`, name: `img${i}`, path: `/files/img${i}.png`, alt: '', size: 1 })),
    categories: [{ id: 'c1', label: '分類一', children: [] }],
  })
  const now = Date.now()
  for (const [key, name, until, env] of [['open-site', '開著的站', new Date(now + 3600_000), 'test'], ['closed-site', '關著的站', null, 'prod']] as const) {
    await repo.insert({
      key, name, env, backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(key === 'open-site' ? PW : PW, KEY),
      enabledUntil: until, createdBy: { sub: 'u', name: 'U' },
    })
  }
})
afterAll(() => fake.close())

let client: Client
async function connect(): Promise<void> {
  const deps = { repo, key: KEY, ip: '1.2.3.4' } as unknown as SitesDeps
  const server = buildMcpServer(buildMcpContext(deps, { sub: 'u1', name: 'PM' }))
  const [a, b] = InMemoryTransport.createLinkedPair()
  client = new Client({ name: 't', version: '1' })
  await Promise.all([server.connect(a), client.connect(b)])
}
beforeEach(async () => {
  for (const r of repo.rows) dropDcsnSession(r.id)
  await connect()
})
afterEach(() => client.close())

const call = (name: string, args: Record<string, unknown>) =>
  client.callTool({ name, arguments: args }) as Promise<{ isError?: boolean, content: { type: string, text: string }[] }>
const json = (r: Awaited<ReturnType<typeof call>>) => JSON.parse(r.content[0]!.text)

describe('MCP 唯讀工具', () => {
  it('listTools 的唯讀工具有八個（含 schema 計畫的 get_plan、上傳區的 list_my_drops），每個都有中文 description', async () => {
    const { tools: all } = await client.listTools()
    const tools = all.filter(t => t.annotations?.readOnlyHint)
    expect(tools.map(t => t.name).sort()).toEqual(['get_plan', 'get_schema', 'list_categories', 'list_media', 'list_my_drops', 'list_sites', 'read_content', 'site_overview'])
    for (const t of tools) expect(t.description).toMatch(/[一-鿿]/)
  })

  it('list_sites 回傳 key、名稱、環境、是否開著，不含帳密與網址', async () => {
    const out = json(await call('list_sites', {}))
    expect(out.sites).toHaveLength(2)
    expect(out.sites[0]).toMatchObject({ key: 'open-site', name: '開著的站', env: 'test', open: true, writable: true })
    expect(out.sites[0].openUntil).toEqual(expect.any(String))
    expect(out.sites[1]).toMatchObject({ key: 'closed-site', env: 'prod', open: false, writable: false, openUntil: null })
    const raw = JSON.stringify(out)
    expect(raw).not.toContain(PW)
    expect(raw).not.toContain(fake.base)
    expect(raw).not.toContain('passwordEnc')
  })

  it('讀取不用打開站台（2026-12-14 Les 決定）：關著的正式站也能 site_overview', async () => {
    const r = await call('site_overview', { site: 'closed-site' })
    expect(r.isError).toBeFalsy()
  })

  it('sites.resolve：讀取一律可以；寫入時正式站要打開（訊息提到公司網路），測試站常開', async () => {
    const deps = { repo, key: KEY, ip: '1.2.3.4' } as unknown as DcsnDeps
    const sites = buildMcpContext(deps, { sub: 'u', name: 'U' }).sites
    await expect(sites.resolve('closed-site', 'read')).resolves.toBeTruthy()
    const e = await sites.resolve('closed-site').catch(x => x as Error)
    expect(e).toBeInstanceOf(Error)
    expect((e as Error).message).toContain('公司網路')
    expect((e as Error).message).toContain('關著的站')
    const t = await repo.insert({ key: 'test-closed', name: '關著的測試站', env: 'test', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(PW, KEY), enabledUntil: null, createdBy: { sub: 'u', name: 'U' } })
    await expect(sites.resolve('test-closed')).resolves.toBeTruthy()
    repo.rows.splice(repo.rows.findIndex(x => x.id === t.id), 1)
  })

  it('站台不存在 → isError', async () => {
    const r = await call('site_overview', { site: 'nope' })
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toContain('list_sites')
  })

  it('site_overview 回語系與整理成三組的內容類型', async () => {
    const out = json(await call('site_overview', { site: 'open-site' }))
    expect(out.languages.list.map((l: { value: string }) => l.value)).toEqual(['zh-TW', 'en_US'])
    expect(out.languages.defaultLanguage).toBe('zh-TW')
    expect(out.contentTypes).toEqual({
      single: [{ id: 'home', name: '首頁' }],
      collection: [{ id: 'news', name: '最新消息' }],
      category: [{ id: 'news_cat', name: '消息分類' }],
    })
  })

  it('get_schema 回傳 schema；不存在回 isError', async () => {
    expect(json(await call('get_schema', { site: 'open-site', kind: 'single', id: 'home' }))).toMatchObject({ article: [{ key: 'hero' }] })
    const r = await call('get_schema', { site: 'open-site', kind: 'single', id: 'ghost' })
    expect(r.isError).toBe(true)
  })

  it('read_content single 回傳 article/aside/blocks/version/draft', async () => {
    const out = json(await call('read_content', { site: 'open-site', kind: 'single', id: 'home', lang: 'zh-TW' }))
    expect(out).toEqual({ article: [{ key: 'a' }], aside: [], blocks: [], version: 7, draft: null })
  })

  it('read_content 語系不在清單 → isError 並列出可用語系', async () => {
    const r = await call('read_content', { site: 'open-site', kind: 'single', id: 'home', lang: 'ja' })
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toContain('zh-TW')
    expect(r.content[0]!.text).toContain('en_US')
  })

  it('collection 列表：回傳摘要與 total，不回完整內容', async () => {
    const out = json(await call('read_content', { site: 'open-site', kind: 'collection', id: 'news', lang: 'zh-TW' }))
    expect(out.total).toBe(120)
    expect(out.items).toHaveLength(50)
    expect(out.items[0]).toEqual({ itemId: 'n1', title: '消息 1', slug: 'news-1', hasDraft: true })
    expect(out.items[1].hasDraft).toBe(false)
    const p3 = json(await call('read_content', { site: 'open-site', kind: 'collection', id: 'news', lang: 'zh-TW', page: 3 }))
    expect(p3.items).toHaveLength(20)
    expect(JSON.stringify(out)).not.toContain('"draft"')
  })

  it('collection 列表從 article 的 default block 讀 title／slug（dict 與陣列兩種形狀）', async () => {
    const out = json(await call('read_content', { site: 'open-site', kind: 'collection', id: 'docs', lang: 'zh-TW' }))
    expect(out.items).toEqual([
      { itemId: 'd1', title: '字典形狀標題', slug: 'dict-slug', hasDraft: false },
      { itemId: 'd2', title: '陣列形狀標題', slug: 'arr-slug', hasDraft: true },
    ])
  })

  it('total：有數字用數字；沒給或 null 時回 null 並用 hasMore；剛好 50 筆 hasMore 為 true', async () => {
    const withTotal = json(await call('read_content', { site: 'open-site', kind: 'collection', id: 'news', lang: 'zh-TW', page: 3 }))
    expect(withTotal).toMatchObject({ total: 120, hasMore: false })
    fake.state.collectionTotals = false
    try {
      const noTotal = json(await call('read_content', { site: 'open-site', kind: 'collection', id: 'docs', lang: 'zh-TW' }))
      expect(noTotal).toMatchObject({ total: null, hasMore: false })
      const exact = json(await call('read_content', { site: 'open-site', kind: 'collection', id: 'exact', lang: 'zh-TW' }))
      expect(exact).toMatchObject({ total: null, hasMore: true })
      expect(exact.items).toHaveLength(50)
    } finally { fake.state.collectionTotals = true }
    fake.state.collectionTotals = 'null'
    try {
      const nul = json(await call('read_content', { site: 'open-site', kind: 'collection', id: 'docs', lang: 'zh-TW' }))
      expect(nul.total).toBeNull()
    } finally { fake.state.collectionTotals = true }
  })

  it('collection 有給 itemId → 回傳完整那一筆', async () => {
    const out = json(await call('read_content', { site: 'open-site', kind: 'collection', id: 'news', lang: 'zh-TW', itemId: 'n1' }))
    expect(out).toMatchObject({ id: 'n1', draft: { version: 1 } })
  })

  it('AI 帶來的 id 會 encode：含斜線的 id 不會跑到別的路徑', async () => {
    const before = fake.calls.length
    const r = await call('get_schema', { site: 'open-site', kind: 'single', id: '../collection/news' })
    expect(r.isError).toBe(true)
    expect(fake.calls.slice(before).some(c => c.path.includes('/collection/news'))).toBe(false)
  })

  it('list_media 每頁 20 筆，只回 name/path/alt/_id', async () => {
    const out = json(await call('list_media', { site: 'open-site', page: 2 }))
    expect(out).toMatchObject({ page: 2, total: 25, totalPages: 2 })
    expect(out.items).toHaveLength(5)
    expect(Object.keys(out.items[0]).sort()).toEqual(['_id', 'alt', 'name', 'path'])
    expect(fake.calls.filter(c => c.path === '/dcsn/media').at(-1)!.query).toMatchObject({ page: '2', limit: '20' })
  })

  it('list_categories 回傳分類樹；語系錯誤回 isError', async () => {
    expect(json(await call('list_categories', { site: 'open-site', categoryId: 'news_cat', collection: 'news', lang: 'zh-TW' }))).toEqual([{ id: 'c1', label: '分類一', children: [] }])
    expect((await call('list_categories', { site: 'open-site', categoryId: 'news_cat', collection: 'news', lang: 'xx' })).isError).toBe(true)
  })

  it('專用帳號登入失敗 → isError，訊息不含帳密', async () => {
    await repo.insert({
      key: 'bad-login', name: '壞帳密站', env: 'test', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret('wrong-pw-zzz', KEY),
      enabledUntil: new Date(Date.now() + 3600_000), createdBy: { sub: 'u', name: 'U' },
    })
    const r = await call('site_overview', { site: 'bad-login' })
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toContain('專用帳號登入失敗')
    expect(r.content[0]!.text).toContain('30 分鐘')
    for (const secret of ['wrong-pw-zzz', PW, KEY, 'dev']) expect(r.content[0]!.text).not.toContain(secret)
  })

  it('未預期的錯誤 → 通用訊息，log 只記錯誤碼', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const r = await call('get_schema', { site: 'open-site', kind: 'single', id: 'x' }) // 先確認路徑正常
      expect(r.isError).toBe(true)
      const broken = { repo: { ...repo, findByKey: async () => { throw Object.assign(new Error('mongo says password=hunter2'), { code: 'EBOOM' }) } }, key: KEY, ip: '' } as unknown as SitesDeps
      const server = buildMcpServer(buildMcpContext(broken, { sub: 'u', name: 'U' }))
      const [a, b] = InMemoryTransport.createLinkedPair()
      const c2 = new Client({ name: 't', version: '1' })
      await Promise.all([server.connect(a), c2.connect(b)])
      const out = await c2.callTool({ name: 'site_overview', arguments: { site: 'open-site' } }) as { isError?: boolean, content: { text: string }[] }
      expect(out.isError).toBe(true)
      expect(out.content[0]!.text).toBe('發生錯誤，請稍後再試')
      expect(JSON.stringify(spy.mock.calls)).not.toContain('hunter2')
      expect(JSON.stringify(spy.mock.calls)).toContain('EBOOM')
      await c2.close()
    } finally { spy.mockRestore() }
  })

  it('server instructions 與兩個 prompts 存在', async () => {
    const ins = client.getInstructions()
    expect(ins).toContain('list_sites')
    expect(ins).toContain('發布')
    expect(ins).toContain('公司網路')
    const { prompts } = await client.listPrompts()
    expect(prompts.map(p => p.name).sort()).toEqual(['split-long-document', 'upload-content'])
    const up = await client.getPrompt({ name: 'upload-content', arguments: { site: 'open-site', page: 'home', source_description: '設計稿' } })
    const msg = up.messages[0]!.content as { text: string }
    expect(msg.text).toContain('open-site')
    expect(msg.text).toContain('設計稿')
    const sp = await client.getPrompt({ name: 'split-long-document', arguments: { site: 'open-site', collection: 'news', source_description: '年報.pdf' } })
    expect((sp.messages[0]!.content as { text: string }).text).toContain('年報.pdf')
  })

  it('說明與 prompts 不含帳密或主機名稱', async () => {
    const { SERVER_INSTRUCTIONS, UPLOAD_PROMPT, SPLIT_PROMPT } = await import('../../layers/dcsn/server/utils/mcp/instructions')
    const all = SERVER_INSTRUCTIONS + UPLOAD_PROMPT({ site: 's', page: 'p', source_description: 'd' }) + SPLIT_PROMPT({ site: 's', collection: 'c', source_description: 'd' })
    expect(all).not.toMatch(/password|passwd|developer|https?:\/\//i)
  })
})

// 2026-12-11 SIT 實測 GET /dcsn/collection/{id} 的 contentList：每筆是 _id；article 是 { default: { title, slug }, … }（dict）；
// 從沒發布過的只有 draft.article；沒有草稿時沒有 draft 這個 key。
describe('集合列表每一筆的摘要（SIT 實際形狀）', () => {
  const published = { _id: 'p1', article: { default: { title: '已發布標題', slug: 'pub-slug' }, page_blocks: { blocks: null } }, aside: {}, version: 1, visible: true }
  const draftOnly = { _id: 'd1', draft: { article: { default: { title: '只有草稿', slug: 'draft-slug' } }, aside: {} }, version: 2 }
  const both = { _id: 'b1', article: { default: { title: '舊標題', slug: 'old-slug' } }, draft: { article: { default: { title: '新標題', slug: 'new-slug' } } }, version: 3 }

  it('已發布：標題與 slug 取 article.default；沒有草稿', () => {
    expect(summaryOf(published)).toEqual({ itemId: 'p1', title: '已發布標題', slug: 'pub-slug', hasDraft: false })
  })

  it('只有草稿：標題與 slug 取 draft.article.default', () => {
    expect(summaryOf(draftOnly)).toEqual({ itemId: 'd1', title: '只有草稿', slug: 'draft-slug', hasDraft: true })
  })

  it('已發布又有草稿：摘要用已發布的；slug 去重兩個都要算', () => {
    expect(summaryOf(both)).toEqual({ itemId: 'b1', title: '舊標題', slug: 'old-slug', hasDraft: true })
    expect([...slugsOf(both)].sort()).toEqual(['new-slug', 'old-slug'])
    expect([...slugsOf(draftOnly)]).toEqual(['draft-slug'])
  })
})

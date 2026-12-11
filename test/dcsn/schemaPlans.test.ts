process.env.TOOLS_ALLOW_PRIVATE = '1'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { buildMcpContext } from '../../layers/dcsn/server/utils/mcp/context'
import { buildMcpServer } from '../../layers/dcsn/server/utils/mcp/server'
import { encryptSecret, stableHash } from '../../layers/dcsn/server/utils/secret'
import { dropDcsnSession } from '../../layers/dcsn/server/utils/session'
import type { DcsnDeps } from '../../layers/dcsn/server/utils/deps'
import { approvePlan, getPlanView, listSchemaBackups, PLAN_STALL_MS, rejectPlan, restoreBackup } from '../../layers/dcsn/server/utils/schemaPlans'
import { startFakeDcsn, type FakeDcsn } from './fakeDcsn'
import { memDraftMarkRepo, memSchemaBackupRepo, memSchemaPlanRepo, memSiteRepo, memSnapshotRepo } from './memRepo'


const KEY = 'k'.repeat(32)
const PW = 'pw-secret-9876'
const ORIGIN = 'https://console.example.test'
const load = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), 'utf8'))
const taxonomy = () => ({
  article: [],
  aside: [{ key: 'post_meta', fields: [
    { key: 'id', value: 'news_cat' }, { key: 'name', value: { 'zh-TW': '消息分類' } },
    { key: 'max_selectable', value: '1' }, { key: 'layer', value: '1' },
  ] }],
})
const contentList = () => ({
  single: [{ id: 'home', name: { 'zh-TW': '首頁', en_US: 'Home' }, icon: 'house', display_fields: [] }],
  collection: [{ id: 'news', name: { 'zh-TW': '新聞中心列表頁資料', en_US: 'News list data' }, icon: 'news', display_fields: ['title'] }],
  category: [{ id: 'news_cat', name: { 'zh-TW': '消息分類' }, related: ['news'], icon: '', display_fields: [] }],
})
const newsItem = (id: string, language: string, name: string) => ({
  id, language, version: 1, draft: null, article: { blocks: [] },
  aside: [{ key: 'post_meta', fields: [{ key: 'name', value: name }] }],
})

let fake: FakeDcsn
const repo = memSiteRepo()
let plans = memSchemaPlanRepo()
let backups = memSchemaBackupRepo()
let audit = vi.fn(async (_i: unknown) => {})
let offsetMs = 0
let deps: DcsnDeps

beforeAll(async () => {
  fake = await startFakeDcsn({
    users: { dev: { password: PW, role: 'developer' } },
    languages: { defaultLanguage: 'zh-TW', list: [{ label: '繁體中文', value: 'zh-TW' }, { label: 'English', value: 'en_US' }] },
  })
  await repo.insert({ key: 'site-a', name: '站 A', env: 'test', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(PW, KEY), enabledUntil: new Date(Date.now() + 3 * 3600_000), createdBy: { sub: 'u', name: 'U' } })
})
afterAll(() => fake.close())

let client: Client
async function connect(sub = 'pm1', name = 'PM 小明'): Promise<void> {
  deps = {
    repo, key: KEY, ip: '1.2.3.4', actor: { sub, name }, audit, ensureAuditStore: async () => {},
    marks: memDraftMarkRepo(), snapshots: memSnapshotRepo(), plans, backups,
    now: () => new Date(Date.now() + offsetMs),
  } as unknown as DcsnDeps
  const server = buildMcpServer(buildMcpContext(deps, { sub, name }, { origin: ORIGIN }))
  const [a, b] = InMemoryTransport.createLinkedPair()
  if (client) await client.close()
  client = new Client({ name: 't', version: '1' })
  await Promise.all([server.connect(a), client.connect(b)])
}

beforeEach(async () => {
  for (const r of repo.rows) dropDcsnSession(r.id)
  plans = memSchemaPlanRepo()
  backups = memSchemaBackupRepo()
  audit = vi.fn(async (_i: unknown) => {})
  offsetMs = 0
  fake.state.contentList = contentList() as unknown as unknown[]
  fake.state.schemas = { 'single/home': load('single-array'), 'collection/news': load('collection-dict'), 'category/news_cat': taxonomy() }
  fake.state.collections = { news: [newsItem('n1', 'zh-TW', '新聞中心'), newsItem('n2', 'en_US', 'Newsroom'), newsItem('n3', 'zh-TW', '另一篇')] }
  fake.state.schemaCorruptNext = 0
  fake.calls.length = 0
  await connect()
})
afterEach(() => client.close())

type Res = { isError?: boolean, content: { type: string, text: string }[] }
const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<Res>
const json = (r: Res) => JSON.parse(r.content[0]!.text)
const errText = (r: Res) => { expect(r.isError).toBe(true); return r.content[0]!.text }
const schemaPosts = () => fake.calls.filter(c => c.method === 'POST' && c.path.startsWith('/dcsn/schema/'))
const PM = { sub: 'pm1', name: 'PM 小明' }
const OTHER = { sub: 'pm2', name: '別人' }
const addSubtitle = { op: 'addField', location: 'article', blockKey: 'hero', field: { key: 'subtitle', type: 'text', label: '副標題' } }
const proposeHome = (changes: unknown[] = [addSubtitle]) => call('propose_schema_change', { site: 'site-a', kind: 'single', id: 'home', changes })
const actions = () => audit.mock.calls.map(c => (c[0] as { action: string, result: string }).action + ':' + (c[0] as { result: string }).result)

async function approvedHome(): Promise<string> {
  const { planId } = json(await proposeHome())
  await approvePlan(deps, PM, planId)
  return planId
}

describe('schema 計畫：提出', () => {
  it('工具註冊：四個工具、中文說明；execute_plan 標為破壞性；說明提到核准連結與公司網路', async () => {
    const { tools } = await client.listTools()
    const by = Object.fromEntries(tools.map(t => [t.name, t]))
    for (const n of ['propose_schema_change', 'propose_taxonomy', 'get_plan', 'execute_plan']) {
      expect(by[n]).toBeDefined()
      expect(by[n]!.description).toMatch(/[一-鿿]/)
    }
    expect(by.execute_plan!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false })
    expect(by.get_plan!.annotations?.readOnlyHint).toBe(true)
    expect(by.propose_schema_change!.description).toContain('公司網路')
    expect(by.propose_schema_change!.description).toContain('execute_plan')
  })

  it('提出：刪欄位的改動 → 拒絕，不存計畫', async () => {
    const r = await proposeHome([{ op: 'reorder', location: 'article', blockKey: 'hero', order: [] }])
    expect(errText(r)).toContain('排列')
    expect(plans.rows).toHaveLength(0)
    expect(schemaPosts()).toHaveLength(0)
  })

  it('提出成功：回傳核准連結與摘要，狀態 proposed', async () => {
    const out = json(await proposeHome())
    expect(out.planId).toMatch(/^[A-Z2-9]{8}$/)
    expect(out.approveUrl).toBe(`${ORIGIN}/dcsn/plans/${out.planId}`)
    expect(out.summary.addedKeys).toEqual(['article.hero.subtitle'])
    expect(new Date(out.expiresAt).getTime() - Date.now()).toBeGreaterThan(29 * 60_000)
    expect(new Date(out.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(30 * 60_000)
    expect(plans.rows).toHaveLength(1)
    expect(plans.rows[0]).toMatchObject({ status: 'proposed', kind: 'single', contentId: 'home', proposer: PM, beforeHash: stableHash(load('single-array')) })
    expect(plans.rows[0]!.affected).toMatchObject({ pages: 1 })
    expect(schemaPosts()).toHaveLength(0)
    expect(actions()).toEqual(['dcsn.schema.propose:ok'])
    // 操作紀錄不放 schema 內容
    expect(JSON.stringify(audit.mock.calls)).not.toContain('副標題')
  })

  it('collection：受影響的頁面是集合總筆數', async () => {
    const out = json(await call('propose_schema_change', { site: 'site-a', kind: 'collection', id: 'news', changes: [{ op: 'addField', location: 'article', blockKey: 'body', field: { key: 'summary', type: 'text', label: '摘要' } }] }))
    expect(out.affected.pages).toBe(2) // 預設語系 zh-TW 的筆數
    expect(plans.rows[0]).toMatchObject({ kind: 'collection', contentId: 'news' })
  })
})

describe('schema 計畫：核准', () => {
  it('別人核准 → 403', async () => {
    const { planId } = json(await proposeHome())
    await expect(approvePlan(deps, OTHER, planId)).rejects.toMatchObject({ statusCode: 403, message: '只有提出這個計畫的人可以核准' })
    await expect(rejectPlan(deps, OTHER, planId)).rejects.toMatchObject({ statusCode: 403 })
    expect(plans.rows[0]!.status).toBe('proposed')
    const view = await getPlanView(deps, OTHER, planId)
    expect(view).toMatchObject({ isProposer: false, canApprove: false })
    expect(view.blockedReason).toContain('只有提出')
  })

  it('本人核准 → approved，記操作紀錄；不能再核准一次', async () => {
    const { planId } = json(await proposeHome())
    const view = await getPlanView(deps, PM, planId)
    expect(view).toMatchObject({ canApprove: true, site: { key: 'site-a', name: '站 A' }, summary: { addedKeys: ['article.hero.subtitle'] } })
    expect(view).not.toHaveProperty('after')
    await approvePlan(deps, PM, planId)
    expect(plans.rows[0]).toMatchObject({ status: 'approved' })
    expect(plans.rows[0]!.approvedAt).toBeInstanceOf(Date)
    await expect(approvePlan(deps, PM, planId)).rejects.toMatchObject({ statusCode: 409 })
    expect(actions()).toContain('dcsn.schema.approve:ok')
  })

  it('拒絕 → rejected，之後不能執行', async () => {
    const { planId } = json(await proposeHome())
    await rejectPlan(deps, PM, planId)
    expect(plans.rows[0]!.status).toBe('rejected')
    expect(errText(await call('execute_plan', { planId }))).toContain('核准')
    expect(actions()).toContain('dcsn.schema.reject:ok')
  })

  it('找不到的計畫 → 404', async () => {
    await expect(approvePlan(deps, PM, 'NOPE2345')).rejects.toMatchObject({ statusCode: 404 })
    await expect(getPlanView(deps, PM, 'NOPE2345')).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('schema 計畫：執行', () => {
  it('未核准就執行 → 拒絕', async () => {
    const { planId } = json(await proposeHome())
    expect(errText(await call('execute_plan', { planId }))).toContain('還沒有核准')
    expect(schemaPosts()).toHaveLength(0)
    expect(plans.rows[0]!.status).toBe('proposed')
  })

  it('過期（31 分鐘）→ 不能核准也不能執行', async () => {
    const { planId } = json(await proposeHome())
    offsetMs = 31 * 60_000
    await expect(approvePlan(deps, PM, planId)).rejects.toMatchObject({ statusCode: 409 })
    offsetMs = 0
    await approvePlan(deps, PM, planId)
    offsetMs = 31 * 60_000
    expect(errText(await call('execute_plan', { planId }))).toContain('過期')
    expect(schemaPosts()).toHaveLength(0)
  })

  it('別人執行 → 找不到；get_plan 查別人的計畫 → 找不到', async () => {
    const planId = await approvedHome()
    await connect(OTHER.sub, OTHER.name)
    expect(errText(await call('execute_plan', { planId }))).toContain('找不到')
    expect(errText(await call('get_plan', { planId }))).toContain('找不到')
    expect(schemaPosts()).toHaveLength(0)
    await connect()
    expect(json(await call('get_plan', { planId }))).toMatchObject({ planId, status: 'approved' })
  })

  it('核准後 schema 被別人改過 → 執行拒絕「請重新提出」', async () => {
    const planId = await approvedHome()
    ;(fake.state.schemas['single/home'] as any).article[0].fields[0].label = '別人改過'
    expect(errText(await call('execute_plan', { planId }))).toContain('請重新提出')
    expect(schemaPosts()).toHaveLength(0)
    expect(plans.rows[0]!.status).toBe('failed')
    expect(backups.rows).toHaveLength(0)
  })

  it('執行成功：先備份、POST 帶 {schema, meta}、meta.name 為原值、狀態 executed', async () => {
    const planId = await approvedHome()
    const out = json(await call('execute_plan', { planId }))
    expect(out).toMatchObject({ planId, status: 'executed' })
    expect(backups.rows).toHaveLength(1)
    expect(backups.rows[0]).toMatchObject({ kind: 'single', contentId: 'home', reason: `plan:${planId}`, schema: load('single-array'), actor: PM })
    expect(out.backupId).toBe(backups.rows[0]!.id)
    const posts = schemaPosts()
    expect(posts).toHaveLength(1)
    expect(posts[0]!.path).toBe('/dcsn/schema/single/home')
    const body = posts[0]!.body as { schema: any, meta: any }
    expect(Object.keys(body).sort()).toEqual(['meta', 'schema'])
    expect(body.meta).toEqual({ id: 'home', name: { 'zh-TW': '首頁', en_US: 'Home' }, icon: 'house', display_fields: [] })
    expect(body.schema.article[1].fields.map((f: any) => f.key)).toEqual(['heading', 'subtitle'])
    expect(plans.rows[0]).toMatchObject({ status: 'executed', backupId: backups.rows[0]!.id })
    expect(plans.rows[0]!.executedAt).toBeInstanceOf(Date)
    // 備份在 POST 之前
    const getIdx = fake.calls.findIndex(c => c.method === 'GET' && c.path === '/dcsn/schema/single/home')
    expect(getIdx).toBeLessThan(fake.calls.indexOf(posts[0]!))
    expect(actions()).toContain('dcsn.schema.execute:ok')
    const exec = audit.mock.calls.map(c => c[0] as any).find(a => a.action === 'dcsn.schema.execute')
    expect(exec.changes).toMatchObject({ planId: [null, planId], backupId: [null, backups.rows[0]!.id], addedCount: [null, 1] })
    expect(JSON.stringify(exec)).not.toContain('副標題')
    // 執行過不能再執行
    expect(errText(await call('execute_plan', { planId }))).toContain('已經執行')
    expect(schemaPosts()).toHaveLength(1)
  })

  it('collection：{type} 用 kind 參數，meta 名稱原樣用 getcontentlist（不用 post_meta.name；SIT 實測側欄顯示的就是 meta.name）', async () => {
    const { planId } = json(await call('propose_schema_change', { site: 'site-a', kind: 'collection', id: 'news', changes: [{ op: 'addField', location: 'article', blockKey: 'body', field: { key: 'summary', type: 'text', label: '摘要' } }] }))
    await approvePlan(deps, PM, planId)
    expect(json(await call('execute_plan', { planId })).status).toBe('executed')
    const body = schemaPosts()[0]!.body as { meta: any }
    expect(schemaPosts()[0]!.path).toBe('/dcsn/schema/collection/news')
    expect(body.meta).toEqual({ id: 'news', name: { 'zh-TW': '新聞中心列表頁資料', en_US: 'News list data' }, icon: 'news', display_fields: ['title'] })
  })

  it('POST 後讀回少欄位 → 自動用備份還原、狀態 failed', async () => {
    const planId = await approvedHome()
    fake.state.schemaCorruptNext = 1
    const r = await call('execute_plan', { planId })
    expect(errText(r)).toContain('已用備份')
    expect(schemaPosts()).toHaveLength(2)
    expect((schemaPosts()[1]!.body as any).schema).toEqual(load('single-array'))
    expect((schemaPosts()[1]!.body as any).meta.name).toEqual({ 'zh-TW': '首頁', en_US: 'Home' })
    expect(fake.state.schemas['single/home']).toEqual(load('single-array'))
    expect(plans.rows[0]!.status).toBe('failed')
    expect(plans.rows[0]!.error).toContain('已用備份')
    expect(actions()).toContain('dcsn.schema.execute:error')
  })

  it('還原也失敗 → failed，錯誤寫明還原失敗與備份編號，不宣稱成功', async () => {
    const planId = await approvedHome()
    fake.state.schemaCorruptNext = 2
    const text = errText(await call('execute_plan', { planId }))
    const backupId = backups.rows[0]!.id
    expect(text).toContain('還原也失敗')
    expect(text).toContain(backupId)
    expect(plans.rows[0]).toMatchObject({ status: 'failed', backupId })
    expect(plans.rows[0]!.error).toContain(backupId)
  })

  it('備份存好就把 backupId 寫回計畫：之後的步驟中斷，計畫頁仍看得到備份可以還原', async () => {
    const planId = await approvedHome()
    // 模擬 POST 之後程序中斷：寫回最終狀態（executed／failed）的那一步拋錯
    const orig = plans.transition.bind(plans)
    plans.transition = async (id, from, patch, notExpiredAt) => {
      if (patch.status === 'executed' || patch.status === 'failed') throw new Error('mongo down')
      return orig(id, from, patch, notExpiredAt)
    }
    fake.state.schemaCorruptNext = 1
    expect((await call('execute_plan', { planId })).isError).toBe(true)
    expect(backups.rows).toHaveLength(1)
    expect(plans.rows[0]).toMatchObject({ status: 'executing', backupId: backups.rows[0]!.id })
    const view = await getPlanView(deps, PM, planId)
    expect(view.backupId).toBe(backups.rows[0]!.id)
    expect(view.status).toBe('executing')
    // 剛開始執行：還算「執行中」，不顯示可能中斷與還原；超過 PLAN_STALL_MS 才標示可能中斷
    expect(plans.rows[0]!.executingAt).toBeInstanceOf(Date)
    expect(view.possiblyInterrupted).toBe(false)
    offsetMs = PLAN_STALL_MS - 1000
    expect((await getPlanView(deps, PM, planId)).possiblyInterrupted).toBe(false)
    offsetMs = PLAN_STALL_MS + 1000
    expect((await getPlanView(deps, PM, planId)).possiblyInterrupted).toBe(true)
  })

  it('PLAN_STALL_MS 是 5 分鐘；不是 executing 的計畫永遠不標示可能中斷', async () => {
    expect(PLAN_STALL_MS).toBe(5 * 60_000)
    const planId = await approvedHome()
    expect(json(await call('execute_plan', { planId })).status).toBe('executed')
    offsetMs = 60 * 60_000
    expect((await getPlanView(deps, PM, planId)).possiblyInterrupted).toBe(false)
  })

  it('POST 送到後台的當下，計畫已帶 backupId（POST 途中當掉也救得回來）', async () => {
    const planId = await approvedHome()
    let backupIdAtPost: string | null | undefined
    // 後台處理 schema POST 時會讀 schemaCorruptNext：借這個時間點看計畫的狀態
    Object.defineProperty(fake.state, 'schemaCorruptNext', {
      configurable: true,
      get: () => { backupIdAtPost = plans.rows[0]!.backupId; return 0 },
      set: () => {},
    })
    try {
      expect(json(await call('execute_plan', { planId })).status).toBe('executed')
    } finally {
      Object.defineProperty(fake.state, 'schemaCorruptNext', { configurable: true, writable: true, value: 0 })
    }
    expect(backupIdAtPost).toBe(backups.rows[0]!.id)
  })

  it('同一個計畫同時執行兩次 → 只會執行一次', async () => {
    const planId = await approvedHome()
    const [a, b] = await Promise.all([call('execute_plan', { planId }), call('execute_plan', { planId })])
    const oks = [a, b].filter(r => !r.isError)
    expect(oks).toHaveLength(1)
    expect(schemaPosts()).toHaveLength(1)
    expect(backups.rows).toHaveLength(1)
  })

  it('getcontentlist 找不到這個內容類型 → 不 POST，計畫維持 approved', async () => {
    const planId = await approvedHome()
    fake.state.contentList = { single: [], collection: [], category: [] } as unknown as unknown[]
    expect(errText(await call('execute_plan', { planId }))).toContain('meta')
    expect(schemaPosts()).toHaveLength(0)
    expect(plans.rows[0]!.status).toBe('approved')
  })
})

describe('schema 備份還原', () => {
  it('還原備份：先備份現況，再寫回，讀回雜湊相同', async () => {
    const planId = await approvedHome()
    await call('execute_plan', { planId })
    const backupId = backups.rows[0]!.id
    fake.calls.length = 0
    const out = await restoreBackup(deps, PM, backupId)
    expect(backups.rows).toHaveLength(2)
    expect(backups.rows[1]).toMatchObject({ reason: 'restore', actor: PM })
    expect((backups.rows[1]!.schema as any).article[1].fields.map((f: any) => f.key)).toEqual(['heading', 'subtitle'])
    expect(schemaPosts()).toHaveLength(1)
    expect(schemaPosts()[0]!.body).toMatchObject({ schema: load('single-array'), meta: { id: 'home', name: { 'zh-TW': '首頁', en_US: 'Home' } } })
    expect(stableHash(fake.state.schemas['single/home'])).toBe(stableHash(load('single-array')))
    expect(out).toMatchObject({ restored: true, backupId, currentBackupId: backups.rows[1]!.id })
    expect(actions()).toContain('dcsn.schema.restore:ok')
  })

  it('還原後讀回不同 → 回報錯誤（不再自動還原）', async () => {
    const planId = await approvedHome()
    await call('execute_plan', { planId })
    fake.state.schemaCorruptNext = 1
    fake.calls.length = 0
    await expect(restoreBackup(deps, PM, backups.rows[0]!.id)).rejects.toMatchObject({ statusCode: 502 })
    expect(schemaPosts()).toHaveLength(1)
    expect(actions()).toContain('dcsn.schema.restore:error')
  })

  it('列出備份不含 schema 內容', async () => {
    const planId = await approvedHome()
    await call('execute_plan', { planId })
    const list = await listSchemaBackups(deps, {})
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ siteKey: 'site-a', kind: 'single', contentId: 'home', reason: `plan:${planId}` })
    expect(list[0]).not.toHaveProperty('schema')
  })
})

describe('taxonomy', () => {
  const base = { site: 'site-a', name: { 'zh-TW': '支援標籤' }, related: ['news'], cloneFrom: 'news_cat', maxSelectable: 0, layer: 1 }

  it('taxonomy：categoryId 已存在 → 拒絕；新 id → meta.related 正確', async () => {
    expect(errText(await call('propose_taxonomy', { ...base, categoryId: 'news_cat' }))).toContain('已經存在')
    expect(plans.rows).toHaveLength(0)

    const out = json(await call('propose_taxonomy', { ...base, categoryId: 'support_tag' }))
    expect(plans.rows[0]).toMatchObject({ kind: 'category', contentId: 'support_tag', status: 'proposed' })
    expect(plans.rows[0]!.meta).toEqual({ id: 'support_tag', name: { 'zh-TW': '支援標籤' }, related: ['news'], icon: '', display_fields: [] })
    await approvePlan(deps, PM, out.planId)
    expect(json(await call('execute_plan', { planId: out.planId })).status).toBe('executed')
    const post = schemaPosts()[0]!
    expect(post.path).toBe('/dcsn/schema/category/support_tag')
    expect((post.body as any).meta.related).toEqual(['news'])
    const f = Object.fromEntries((post.body as any).schema.aside[0].fields.map((x: any) => [x.key, x.value]))
    expect(f).toEqual({ id: 'support_tag', name: { 'zh-TW': '支援標籤' }, max_selectable: '0', layer: '1' })
    expect(fake.state.schemas['category/news_cat']).toEqual(taxonomy())
  })

  it('related 不是既有集合 → 拒絕', async () => {
    expect(errText(await call('propose_taxonomy', { ...base, categoryId: 'x_tag', related: ['nope'] }))).toContain('nope')
  })

  it('核准後同 id 已被建立 → 執行拒絕、不覆蓋', async () => {
    const { planId } = json(await call('propose_taxonomy', { ...base, categoryId: 'support_tag' }))
    await approvePlan(deps, PM, planId)
    ;(fake.state.contentList as any).category.push({ id: 'support_tag', name: 'x', related: [] })
    expect(errText(await call('execute_plan', { planId }))).toContain('請重新提出')
    expect(schemaPosts()).toHaveLength(0)
  })
})

describe('schema 計畫：改名稱（rename，2026-12-11 Les 決定加；修 SIT esg_test 被洗掉的側欄名）', () => {
  const proposeNews = (changes: unknown[]) => call('propose_schema_change', { site: 'site-a', kind: 'collection', id: 'news', changes })

  it('只改名稱：摘要列出名稱前後（沒給的語系保留原值）→ 核准 → 執行：schema 原樣、meta 用新名稱、getcontentlist 讀回一致', async () => {
    const before = structuredClone(fake.state.schemas['collection/news'])
    const p = json(await proposeNews([{ op: 'rename', name: { 'zh-TW': '新聞中心' } }]))
    expect(p.summary.rename).toEqual({
      before: { 'zh-TW': '新聞中心列表頁資料', en_US: 'News list data' },
      after: { 'zh-TW': '新聞中心', en_US: 'News list data' },
    })
    expect(p.summary.addedKeys).toEqual([])
    await approvePlan(deps, PM, p.planId)
    const r = json(await call('execute_plan', { planId: p.planId }))
    expect(r.status).toBe('executed')
    const body = schemaPosts()[0]!.body as { schema: unknown, meta: { name: unknown, icon: unknown } }
    expect(body.schema).toEqual(before)
    expect(body.meta).toMatchObject({ name: { 'zh-TW': '新聞中心', en_US: 'News list data' }, icon: 'news' })
    const entry = (fake.state.contentList as unknown as { collection: { id: string, name: unknown }[] }).collection.find(e => e.id === 'news')!
    expect(entry.name).toEqual({ 'zh-TW': '新聞中心', en_US: 'News list data' })
  })

  it('改名稱可以跟加欄位放在同一個計畫', async () => {
    const p = json(await proposeNews([
      { op: 'addField', location: 'article', blockKey: 'body', field: { key: 'summary', type: 'text', label: '摘要' } },
      { op: 'rename', name: { 'zh-TW': '新聞中心', en_US: 'Newsroom' } },
    ]))
    expect(p.summary.addedKeys).toContain('article.body.summary')
    expect(p.summary.rename.after).toEqual({ 'zh-TW': '新聞中心', en_US: 'Newsroom' })
    await approvePlan(deps, PM, p.planId)
    expect(json(await call('execute_plan', { planId: p.planId })).status).toBe('executed')
    expect((schemaPosts()[0]!.body as { meta: { name: unknown } }).meta.name).toEqual({ 'zh-TW': '新聞中心', en_US: 'Newsroom' })
  })

  it('語系不在站台清單、名稱跟現在一樣、一個計畫兩次 rename → 拒絕，不建立計畫', async () => {
    expect(errText(await proposeNews([{ op: 'rename', name: { ja: 'ニュース' } }]))).toContain('ja')
    expect(errText(await proposeNews([{ op: 'rename', name: { 'zh-TW': '新聞中心列表頁資料' } }]))).toContain('不會讓 schema 或名稱有任何變化')
    expect(errText(await proposeNews([{ op: 'rename', name: { 'zh-TW': 'A' } }, { op: 'rename', name: { en_US: 'B' } }]))).toContain('一次')
    expect(plans.rows).toHaveLength(0)
  })

  it('執行後 getcontentlist 的名稱跟送出的不同 → 驗證失敗，用備份與原本的名稱還原', async () => {
    const p = json(await proposeNews([{ op: 'rename', name: { 'zh-TW': '新聞中心' } }]))
    await approvePlan(deps, PM, p.planId)
    fake.state.ignoreMetaNext = 1
    expect(errText(await call('execute_plan', { planId: p.planId }))).toContain('名稱')
    const last = schemaPosts().at(-1)!.body as { meta: { name: unknown } }
    expect(last.meta.name).toEqual({ 'zh-TW': '新聞中心列表頁資料', en_US: 'News list data' })
    expect(plans.rows[0]!.status).toBe('failed')
  })
})


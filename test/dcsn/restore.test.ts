process.env.TOOLS_ALLOW_PRIVATE = '1'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { forgetRelationMode, restoreSnapshot, listSnapshots } from '../../layers/dcsn/server/utils/content'
import { encryptSecret } from '../../layers/dcsn/server/utils/secret'
import { dropDcsnSession } from '../../layers/dcsn/server/utils/session'
import type { DcsnDeps } from '../../layers/dcsn/server/utils/deps'
import { startFakeDcsn, type FakeDcsn } from './fakeDcsn'
import { memDraftMarkRepo, memSiteRepo, memSnapshotRepo } from './memRepo'

const KEY = 'k'.repeat(32)
const PW = 'pw-secret-9876'
const SECRET_BODY = '機密內文-不可進操作紀錄-XYZ'
const USER = { sub: 'console-1', name: '管理員' }
let fake: FakeDcsn
const repo = memSiteRepo()
let marks = memDraftMarkRepo()
let snapshots = memSnapshotRepo()
let audit = vi.fn(async (_a: unknown) => {})
let siteId = ''

const article = (text: string, slug?: string) => [
  { key: 'default', fields: [{ key: 'title', value: text }, ...(slug ? [{ key: 'slug', value: slug }] : [])] },
]
const homeKey = 'home/zh-TW'
const home = () => fake.state.singles[homeKey] as { version: number, draft: { article: unknown } | null, article: unknown }
const deps = () => ({ repo, key: KEY, ip: '1.2.3.4', actor: USER, audit, ensureAuditStore: async () => {}, marks, snapshots }) as unknown as DcsnDeps
const posts = (part: string) => fake.calls.filter(c => c.method === 'POST' && c.path.includes(part) && c.path !== '/dcsn/login')

const seed = async (over: Partial<Parameters<typeof snapshots.insert>[0]> & { afterVersion?: number | null } = {}) => {
  const { afterVersion = 7, ...rest } = over
  const doc = await snapshots.insert({
    siteId, kind: 'single', contentId: 'home', itemId: '', lang: 'zh-TW', action: 'write',
    before: { article: article('快照時的首頁'), aside: [], blocks: [], version: 5, draft: null },
    actor: { sub: 'u1', name: 'PM 小明' }, ...rest,
  })
  if (afterVersion !== null) await snapshots.setAfterVersion(doc.id, afterVersion)
  return doc.id
}

beforeAll(async () => {
  fake = await startFakeDcsn({
    users: { dev: { password: PW, role: 'developer' } },
    languages: { defaultLanguage: 'zh-TW', list: [{ label: '繁體中文', value: 'zh-TW' }] },
    singles: {},
    collections: {},
  })
  const site = await repo.insert({ key: 'site-a', name: '站 A', env: 'test', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(PW, KEY), enabledUntil: null, createdBy: { sub: 'u', name: 'U' } })
  siteId = site.id
})
afterAll(() => fake.close())

beforeEach(() => {
  for (const r of repo.rows) { dropDcsnSession(r.id); forgetRelationMode(r.id) }
  marks = memDraftMarkRepo()
  snapshots = memSnapshotRepo()
  audit = vi.fn(async () => {})
  fake.state.singles = { [homeKey]: { article: article(`現在的首頁 ${SECRET_BODY}`), aside: [], blocks: [], version: 7, draft: null } }
  fake.state.collections = { news: [] }
  fake.state.relationMode = 'translation_id'
  fake.state.conflictOnce = 0
  fake.state.afterSave = undefined
  fake.state.afterReview = undefined
  fake.state.onConflict = undefined
  fake.calls.length = 0
})

describe('restoreSnapshot', () => {
  it('create 快照 → 400「這筆是 AI 新增的…」，沒有碰後台', async () => {
    const id = await seed({ action: 'create', before: null })
    await expect(restoreSnapshot(deps(), USER, id, { publish: false })).rejects.toMatchObject({ statusCode: 400, message: '這筆是 AI 新增的，要刪除請到後台處理' })
    expect(fake.calls.filter(c => c.path !== '/dcsn/login')).toHaveLength(0)
  })

  it('找不到快照 → 404', async () => {
    await expect(restoreSnapshot(deps(), USER, 'nope', { publish: false })).rejects.toMatchObject({ statusCode: 404 })
  })

  it('之後有人改過 → needs_confirm 帶差異且不寫入；帶 confirmChanged → 還原', async () => {
    const id = await seed({ afterVersion: 6 })
    const first = await restoreSnapshot(deps(), USER, id, { publish: false })
    expect(first.status).toBe('needs_confirm')
    if (first.status !== 'needs_confirm') throw new Error('unreachable')
    expect(JSON.stringify(first.diff.current)).toContain('現在的首頁')
    expect(JSON.stringify(first.diff.snapshot)).toContain('快照時的首頁')
    expect(posts('/dcsn/single')).toHaveLength(0)
    expect(snapshots.rows).toHaveLength(1)

    expect(await restoreSnapshot(deps(), USER, id, { publish: false, confirmChanged: true })).toEqual({ status: 'restored' })
    expect(JSON.stringify(home().draft?.article)).toContain('快照時的首頁')
  })

  it('afterVersion 是 null（無法證明沒被改過）→ needs_confirm', async () => {
    const id = await seed({ afterVersion: null })
    expect((await restoreSnapshot(deps(), USER, id, { publish: false })).status).toBe('needs_confirm')
    expect(posts('/dcsn/single')).toHaveLength(0)
  })

  it('版本相同直接還原：只寫草稿，不呼叫 review；先存目前狀態的快照（可再還原）', async () => {
    const id = await seed()
    expect(await restoreSnapshot(deps(), USER, id, { publish: false })).toEqual({ status: 'restored' })
    expect(posts('/dcsn/single/home')).toHaveLength(1)
    expect(posts('/dcsn/review')).toHaveLength(0)
    expect(JSON.stringify(home().draft?.article)).toContain('快照時的首頁')
    const saved = snapshots.rows.find(s => s.id !== id)!
    expect(saved).toMatchObject({ action: 'write', actor: { sub: USER.sub, name: USER.name }, afterVersion: 8 })
    expect(JSON.stringify(saved.before)).toContain('現在的首頁')
    expect(snapshots.rows.find(s => s.id === id)).toMatchObject({ restoredBy: { sub: USER.sub, name: USER.name } })
    expect(snapshots.rows.find(s => s.id === id)!.restoredAt).toBeInstanceOf(Date)
  })

  it('publish:true 才呼叫 review，內容發布出去', async () => {
    const id = await seed()
    expect(await restoreSnapshot(deps(), USER, id, { publish: true })).toEqual({ status: 'restored' })
    expect(posts('/dcsn/single/home')).toHaveLength(1)
    expect(posts('/dcsn/review/single/home')).toHaveLength(1)
    expect(home().draft).toBeNull()
    expect(JSON.stringify(home().article)).toContain('快照時的首頁')
  })

  it('before 有 draft 時用 draft 內容還原', async () => {
    const id = await seed({ before: { article: article('已發布的舊版'), aside: [], blocks: [], version: 5, draft: { article: article('快照時的草稿'), aside: [] } } })
    await restoreSnapshot(deps(), USER, id, { publish: false })
    const sent = JSON.stringify((posts('/dcsn/single/home')[0]!.body as { article: unknown }).article)
    expect(sent).toContain('快照時的草稿')
    expect(sent).not.toContain('已發布的舊版')
  })

  it('沒有草稿時 before 的 blocks 也要還原', async () => {
    const id = await seed({ before: { article: article('x'), aside: [], blocks: [{ key: 'hero', fields: [] }], version: 5, draft: null } })
    await restoreSnapshot(deps(), USER, id, { publish: false })
    expect((posts('/dcsn/single/home')[0]!.body as { blocks: unknown }).blocks).toEqual([{ key: 'hero', fields: [] }])
  })

  it('publish 快照：還原成發布前上線的版本，不用當時的草稿', async () => {
    const id = await seed({ action: 'publish', before: { article: article('發布前上線版'), aside: [], blocks: [], version: 5, draft: { article: article('被發布的草稿'), aside: [] } } })
    await restoreSnapshot(deps(), USER, id, { publish: false })
    const sent = JSON.stringify((posts('/dcsn/single/home')[0]!.body as { article: unknown }).article)
    expect(sent).toContain('發布前上線版')
    expect(sent).not.toContain('被發布的草稿')
  })

  it('publish:true 時草稿寫入後被別人換掉 → 409、不呼叫 review、不標已還原', async () => {
    const id = await seed()
    fake.state.afterSave = (i: { draft?: unknown, version: number }) => { i.draft = { article: article('別人剛存的'), aside: [] }; i.version += 1 }
    await expect(restoreSnapshot(deps(), USER, id, { publish: true })).rejects.toMatchObject({ statusCode: 409 })
    expect(posts('/dcsn/review')).toHaveLength(0)
    expect(snapshots.rows.find(s => s.id === id)!.restoredAt).toBeNull()
  })

  it('還原後清掉 PM 的草稿標記（之後 AI 寫入會視為別人的草稿）', async () => {
    const id = await seed()
    await marks.upsert({ siteId, kind: 'single', id: 'home', lang: 'zh-TW' }, { version: 1, hash: 'h', sub: 'u1' })
    await restoreSnapshot(deps(), USER, id, { publish: false })
    expect(marks.rows).toHaveLength(0)
  })

  it('分類簡寫要轉成完整區塊再送（不然分類被洗掉）', async () => {
    const id = await seed({ before: { article: article('x'), aside: [{ category_5: { selected: [1, 2] } }], blocks: [], version: 5, draft: null } })
    await restoreSnapshot(deps(), USER, id, { publish: false })
    const aside = (posts('/dcsn/single/home')[0]!.body as { aside: { key?: string, fields?: unknown[] }[] }).aside
    expect(aside[0]).toMatchObject({ key: 'category_5', categoryId: '5' })
    expect(aside[0]!.fields).toHaveLength(1)
  })

  it('集合項目：用 translation_id（新版）送出；遇 409 重讀 version 再送一次', async () => {
    fake.state.collections = { news: [{ id: 'n1', version: 3, language: 'zh-TW', translation_id: 'tr-n1', language_relation: null, article: article('現在', 'now'), aside: [], draft: null }] }
    const id = await seed({ kind: 'collection', contentId: 'news', itemId: 'n1', afterVersion: 3, before: { article: article('快照', 'old'), aside: [], version: 2, draft: null } })
    fake.state.conflictOnce = 1
    expect(await restoreSnapshot(deps(), USER, id, { publish: false })).toEqual({ status: 'restored' })
    const bodies = posts('/dcsn/collection/news/n1').map(c => c.body as Record<string, unknown>)
    expect(bodies).toHaveLength(2)
    expect(bodies[1]).toMatchObject({ translation_id: 'tr-n1' })
    expect(bodies[1]).not.toHaveProperty('language_relation')
  })

  it('publish:true 的 409 重送若發現草稿內容被換掉 → 中止、不發布', async () => {
    const id = await seed()
    fake.state.conflictOnce = 0
    // 草稿寫好後，review 第一次收到 409，且此時草稿已被別人換掉
    fake.state.afterSave = () => { fake.state.conflictOnce = 1; fake.state.onConflict = (i: { draft?: unknown }) => { i.draft = { article: article('別人剛存的'), aside: [] } } }
    await expect(restoreSnapshot(deps(), USER, id, { publish: true })).rejects.toMatchObject({ statusCode: 409 })
    expect(posts('/dcsn/review/single/home')).toHaveLength(1)
    expect(JSON.stringify(home().article)).not.toContain('快照時的首頁')
  })

  it('操作紀錄 dcsn.content.restore：changes 只有 publish 與 id，沒有內容全文', async () => {
    const id = await seed()
    await restoreSnapshot(deps(), USER, id, { publish: true })
    expect(audit).toHaveBeenCalledTimes(1)
    const entry = audit.mock.calls[0]![0] as { action: string, result: string, actor: unknown, target: string, changes: Record<string, unknown> }
    expect(entry).toMatchObject({ action: 'dcsn.content.restore', result: 'ok', actor: USER, target: 'site-a/single/home/zh-TW' })
    expect(entry.changes.publish).toEqual([null, true])
    expect(JSON.stringify(audit.mock.calls)).not.toContain(SECRET_BODY)
    expect(JSON.stringify(audit.mock.calls)).not.toContain('快照時的首頁')
  })

  it('needs_confirm 不記操作紀錄；失敗記 error', async () => {
    const id = await seed({ afterVersion: 1 })
    await restoreSnapshot(deps(), USER, id, { publish: false })
    expect(audit).not.toHaveBeenCalled()
    delete (fake.state.singles as Record<string, unknown>)[homeKey]
    await expect(restoreSnapshot(deps(), USER, id, { publish: false, confirmChanged: true })).rejects.toBeTruthy()
    expect(audit.mock.calls[0]![0]).toMatchObject({ action: 'dcsn.content.restore', result: 'error' })
  })
})

describe('listSnapshots', () => {
  it('新到舊、每頁 50 筆、可依站台篩選，不含 before；帶站台名稱與是否已還原', async () => {
    for (let i = 0; i < 53; i++) {
      await snapshots.insert({ siteId, kind: 'single', contentId: `p${i}`, itemId: '', lang: 'zh-TW', action: 'write', before: { secret: SECRET_BODY }, actor: { sub: 'u1', name: 'PM' } })
      snapshots.rows.at(-1)!.createdAt = new Date(2026, 0, 1, 0, 0, i)
    }
    await snapshots.insert({ siteId: 'other', kind: 'single', contentId: 'z', itemId: '', lang: 'zh-TW', action: 'publish', before: null, actor: { sub: 'u1', name: 'PM' } })
    snapshots.rows.at(-1)!.createdAt = new Date(2025, 0, 1)
    const p1 = await listSnapshots(deps(), { page: 1 })
    expect(p1.items).toHaveLength(50)
    expect(p1.hasMore).toBe(true)
    expect(p1.items[0]).toMatchObject({ contentId: 'p52', siteKey: 'site-a', siteName: '站 A', actorName: 'PM', restored: false })
    expect(JSON.stringify(p1)).not.toContain(SECRET_BODY)
    const p2 = await listSnapshots(deps(), { page: 2 })
    expect(p2.items).toHaveLength(4)
    expect(p2.hasMore).toBe(false)
    const only = await listSnapshots(deps(), { siteId, page: 1 })
    expect(only.items.every(i => i.siteId === siteId)).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'
import {
  checkDraft, dcsnSameContent, draftFingerprint, prepareCollectionBody, prepareSingleBody, recordDraftMark, setSnapshotAfterVersion, snapshotBefore,
  toFullCategoryBlocks, uniqueSlug, withSiteLock, type DraftKey,
} from '../../layers/dcsn/server/utils/content'
import { stableHash } from '../../layers/dcsn/server/utils/secret'
import { memDraftMarkRepo, memSnapshotRepo } from './memRepo'

const key: DraftKey = { siteId: 's1', kind: 'single', id: 'home', lang: 'zh-TW' }
const resp = (version: number, draft: unknown) => ({ article: [], aside: [], version, draft })

describe('草稿指紋與守門', () => {
  it('沒有草稿 → 指紋 null、狀態 none', async () => {
    const marks = memDraftMarkRepo()
    expect(draftFingerprint(resp(3, null))).toBeNull()
    expect(draftFingerprint({ version: 3 })).toBeNull()
    expect(await checkDraft(marks, key, resp(3, null), 'u1')).toBe('none')
  })

  it('指紋 = 現況 version + draft 的雜湊', () => {
    expect(draftFingerprint(resp(3, { a: 1, b: 2 }))).toEqual({ version: 3, hash: stableHash({ b: 2, a: 1 }) })
  })

  it('同一位 PM 剛寫的草稿 → own', async () => {
    const marks = memDraftMarkRepo()
    await recordDraftMark(marks, key, resp(3, { x: 1 }), 'u1')
    expect(await checkDraft(marks, key, resp(3, { x: 1 }), 'u1')).toBe('own')
  })

  it('version 相同但內容不同 → 擋（foreign）', async () => {
    const marks = memDraftMarkRepo()
    await recordDraftMark(marks, key, resp(3, { x: 1 }), 'u1')
    expect(await checkDraft(marks, key, resp(3, { x: 2 }), 'u1')).toBe('foreign')
  })

  it('內容相同但 version 不同 → foreign', async () => {
    const marks = memDraftMarkRepo()
    await recordDraftMark(marks, key, resp(3, { x: 1 }), 'u1')
    expect(await checkDraft(marks, key, resp(4, { x: 1 }), 'u1')).toBe('foreign')
  })

  it('寫入者不同 → foreign', async () => {
    const marks = memDraftMarkRepo()
    await recordDraftMark(marks, key, resp(3, { x: 1 }), 'u1')
    expect(await checkDraft(marks, key, resp(3, { x: 1 }), 'u2')).toBe('foreign')
  })

  it('有草稿但沒有 mark（別人在後台存的）→ foreign；不同語系、不同站的 mark 不通用', async () => {
    const marks = memDraftMarkRepo()
    expect(await checkDraft(marks, key, resp(3, { x: 1 }), 'u1')).toBe('foreign')
    await recordDraftMark(marks, key, resp(3, { x: 1 }), 'u1')
    expect(await checkDraft(marks, { ...key, lang: 'en_US' }, resp(3, { x: 1 }), 'u1')).toBe('foreign')
    expect(await checkDraft(marks, { ...key, siteId: 's2' }, resp(3, { x: 1 }), 'u1')).toBe('foreign')
    expect(await checkDraft(marks, { ...key, kind: 'collection', itemId: 'i1' }, resp(3, { x: 1 }), 'u1')).toBe('foreign')
  })

  it('寫入後草稿消失（null）→ 清掉 mark，不留舊指紋', async () => {
    const marks = memDraftMarkRepo()
    await recordDraftMark(marks, key, resp(3, { x: 1 }), 'u1')
    await recordDraftMark(marks, key, resp(4, null), 'u1')
    expect(marks.rows).toHaveLength(0)
  })

  it('重複記錄同一個 key 只留一筆（更新）', async () => {
    const marks = memDraftMarkRepo()
    await recordDraftMark(marks, key, resp(3, { x: 1 }), 'u1')
    await recordDraftMark(marks, key, resp(4, { x: 2 }), 'u2')
    expect(marks.rows).toHaveLength(1)
    expect(marks.rows[0]).toMatchObject({ version: 4, sub: 'u2' })
  })
})

describe('快照', () => {
  it('snapshotBefore 存下寫入前內容，回 snapshotId；afterVersion 之後補上', async () => {
    const snaps = memSnapshotRepo()
    const before = { article: [{ key: 'a' }], version: 5, draft: null }
    const id = await snapshotBefore(snaps, { key, action: 'write', before, actor: { sub: 'u1', name: 'PM' } })
    expect(snaps.rows[0]).toMatchObject({ id, siteId: 's1', kind: 'single', contentId: 'home', itemId: '', lang: 'zh-TW', action: 'write', before, afterVersion: null, actor: { sub: 'u1', name: 'PM' } })
    await setSnapshotAfterVersion(snaps, id, 6)
    expect(snaps.rows[0]!.afterVersion).toBe(6)
  })

  it('新增的快照 before 是 null', async () => {
    const snaps = memSnapshotRepo()
    await snapshotBefore(snaps, { key: { ...key, kind: 'collection', itemId: 'n1' }, action: 'create', before: null, actor: { sub: 'u1', name: 'PM' } })
    expect(snaps.rows[0]).toMatchObject({ action: 'create', before: null, itemId: 'n1' })
  })
})

describe('分類簡寫轉完整區塊', () => {
  const full = (id: string, value: string[]) => ({
    key: `category_${id}`, categoryId: id, title: {}, devShow: false,
    fields: [{ key: 'selected', type: 'category', value, categoryId: id, collectionType: 'blog', label: '' }],
  })

  it('陣列元素形式會轉；其他區塊不動', () => {
    const post = { key: 'post_meta', fields: [] }
    const out = toFullCategoryBlocks([post, { category_blog_category: { selected: ['a', 'b'] } }], 'blog')
    expect(out).toEqual([post, full('blog_category', ['a', 'b'])])
  })

  it('物件形式（aside 本身是 dict）會轉成同鍵的完整區塊', () => {
    const out = toFullCategoryBlocks({ post_meta: { key: 'post_meta' }, category_resource_tag: { selected: ['t1'] } }, 'blog')
    expect(out).toEqual({ post_meta: { key: 'post_meta' }, category_resource_tag: full('resource_tag', ['t1']) })
  })

  it('已經是完整區塊的不動；輸入不被改動', () => {
    const done = full('blog_category', ['x'])
    const input = [done, { category_events: { selected: [] } }]
    const snapshot = JSON.parse(JSON.stringify(input))
    const out = toFullCategoryBlocks(input, 'blog') as unknown[]
    expect(out[0]).toEqual(done)
    expect(out[1]).toEqual({ ...full('events', []) })
    expect(input).toEqual(snapshot)
  })

  it('非分類的東西原樣回傳', () => {
    expect(toFullCategoryBlocks(null, 'blog')).toBeNull()
    expect(toFullCategoryBlocks('x', 'blog')).toBe('x')
    expect(toFullCategoryBlocks([{ key: 'a', fields: [] }], 'blog')).toEqual([{ key: 'a', fields: [] }])
  })
})

describe('collection 寫入 body', () => {
  const get = { version: 4, language: 'zh-TW', translation_id: 'tr-1', language_relation: { en_US: 'x' } }
  const content = { article: [{ key: 'default' }], aside: [] }

  it('translation_id 模式：帶 translation_id，移除 language_relation', () => {
    const body = prepareCollectionBody(get, content, 'translation_id') as Record<string, unknown>
    expect(body).toMatchObject({ version: 4, language: 'zh-TW', translation_id: 'tr-1', article: content.article })
    expect('language_relation' in body).toBe(false)
  })

  it('language_relation 模式：null 補成 {}；不帶 translation_id', () => {
    const body = prepareCollectionBody({ ...get, language_relation: null }, content, 'language_relation') as Record<string, unknown>
    expect(body).toMatchObject({ version: 4, language: 'zh-TW', language_relation: {} })
    expect('translation_id' in body).toBe(false)
    expect((prepareCollectionBody(get, content, 'language_relation') as Record<string, unknown>).language_relation).toEqual({ en_US: 'x' })
  })

  it('GET 沒帶 language 時用呼叫端給的語系', () => {
    expect(prepareCollectionBody({ version: 1 }, content, 'translation_id', 'en_US')).toMatchObject({ language: 'en_US' })
  })
})

describe('single 寫入 body', () => {
  const content = { article: [], aside: [] }
  it('language_relation 是 map 就原樣帶回；null、缺欄位、陣列都不帶；永遠不帶 translation_id', () => {
    expect(prepareSingleBody({ version: 2, language_relation: { en_US: 'x' }, translation_id: 't' }, content, 'zh-TW')).toMatchObject({ version: 2, language: 'zh-TW', language_relation: { en_US: 'x' } })
    expect('translation_id' in prepareSingleBody({ version: 2, translation_id: 't' }, content)).toBe(false)
    for (const lr of [null, undefined, [], 'x']) expect('language_relation' in prepareSingleBody({ version: 2, language_relation: lr }, content)).toBe(false)
  })
})

describe('slug 與站台鎖', () => {
  it('uniqueSlug：a、a-2 已存在 → a-3；沒撞就原樣', () => {
    expect(uniqueSlug(new Set(['a', 'a-2']), 'a')).toBe('a-3')
    expect(uniqueSlug(new Set(['a']), 'b')).toBe('b')
    expect(uniqueSlug(new Set(['a']), 'a')).toBe('a-2')
  })

  it('withSiteLock：同站依序、不同站可並行；前一個失敗不卡住後面', async () => {
    const log: string[] = []
    const task = (name: string, ms: number, fail = false) => async () => {
      log.push(`${name}:start`)
      await new Promise(r => setTimeout(r, ms))
      log.push(`${name}:end`)
      if (fail) throw new Error('boom')
      return name
    }
    const results = await Promise.allSettled([
      withSiteLock('s1', task('a', 20, true)),
      withSiteLock('s1', task('b', 5)),
      withSiteLock('s2', task('c', 5)),
    ])
    expect(results.map(r => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled'])
    expect(log.indexOf('a:end')).toBeLessThan(log.indexOf('b:start'))
    expect(log.indexOf('c:start')).toBeLessThan(log.indexOf('a:end'))
  })
})

// 2026-12-11 SIT 實測：後台存草稿時會把送出的內容跟完整 schema 合併（補上沒送的區塊、空字串日期存成 null、多 language／visible），
// 所以「草稿是不是我們剛寫的」只比我們送出的每個區塊、每個欄位的值。
describe('草稿是否就是剛送出的內容（只比送出的欄位值）', () => {
  const field = (key: string, value: unknown, extra: Record<string, unknown> = {}) => ({ key, value, type: 'text', label: { 'zh-TW': key }, ...extra })
  const sent = {
    article: [{ key: 'default', fields: [field('title', '新標題'), field('slug', 'a-b')] }],
    aside: [{ key: 'post_status', fields: [field('date_created', ''), field('author', '')] }],
  }
  const sitDraft = () => ({
    article: [
      { key: 'default', devShow: false, location: 'article', fields: [field('title', '新標題', { validation: 'required' }), field('slug', 'a-b')] },
      { key: 'page_blocks', fields: [field('blocks', [], { type: 'flexible' })] },
    ],
    aside: [
      { key: 'post_meta', fields: [field('id', 'news')] },
      { key: 'post_status', fields: [field('date_created', null), field('author', '')] },
      { key: 'seo', fields: [field('og_title', '')] },
    ],
    blocks: [{ key: 'default', fields: [field('title', '')] }],
    language: 'zh-TW',
    visible: true,
  })

  it('後台補上沒送的區塊、空字串存成 null、多出 language／visible／blocks → 仍算相同', () => {
    expect(dcsnSameContent(sitDraft(), sent, 'news')).toBe(true)
  })

  it('送出的欄位值在草稿裡不一樣 → 不同', () => {
    const d = sitDraft()
    d.article[0]!.fields[0]!.value = '別人改的標題'
    expect(dcsnSameContent(d, sent, 'news')).toBe(false)
  })

  it('送出的欄位或區塊在草稿裡找不到 → 不同', () => {
    const noField = sitDraft()
    noField.article[0]!.fields = noField.article[0]!.fields.filter(f => f.key !== 'slug')
    expect(dcsnSameContent(noField, sent, 'news')).toBe(false)
    const noBlock = sitDraft()
    noBlock.aside = noBlock.aside.filter(b => b.key !== 'post_status')
    expect(dcsnSameContent(noBlock, sent, 'news')).toBe(false)
  })

  it('草稿不是物件 → 不同', () => {
    expect(dcsnSameContent(null, sent, 'news')).toBe(false)
    expect(dcsnSameContent('x', sent, 'news')).toBe(false)
  })

  it('article 用 {blocks:[…]} 形狀也能比', () => {
    const d = sitDraft()
    expect(dcsnSameContent({ ...d, article: { blocks: d.article } }, sent, 'news')).toBe(true)
    expect(dcsnSameContent(d, { ...sent, article: { blocks: sent.article } } as never, 'news')).toBe(true)
  })

  it('巢狀 flexible 的值：一樣（null 與空字串視為相同）→ 相同；裡面的字不同 → 不同', () => {
    const item = (text: unknown) => [{ key: 'editor_block', fields: [field('content', text)] }]
    const withBlocks = (text: unknown) => ({ ...sent, article: [...sent.article, { key: 'page_blocks', fields: [field('blocks', item(text))] }] })
    const d = sitDraft()
    d.article[1] = { key: 'page_blocks', fields: [field('blocks', item(null), { type: 'flexible' })] }
    expect(dcsnSameContent(d, withBlocks(''), 'news')).toBe(true)
    expect(dcsnSameContent(d, withBlocks('<p>別的</p>'), 'news')).toBe(false)
  })

  it('aside 分類簡寫：送簡寫、草稿是完整區塊 → 相同', () => {
    const s = { ...sent, aside: { category_tag: { selected: ['t1'] } } }
    const d = { ...sitDraft(), aside: toFullCategoryBlocks({ category_tag: { selected: ['t1'] } }, 'news') }
    expect(dcsnSameContent(d, s as never, 'news')).toBe(true)
  })

  it('有送 blocks 才比 blocks', () => {
    const s = { ...sent, blocks: [{ key: 'hero', fields: [field('title', 'Hi')] }] }
    expect(dcsnSameContent(sitDraft(), s, 'news')).toBe(false)
    expect(dcsnSameContent({ ...sitDraft(), blocks: s.blocks }, s, 'news')).toBe(true)
  })
})

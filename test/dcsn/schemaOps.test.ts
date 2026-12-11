import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  applyChanges, cloneTaxonomy, detectShape, rebuildMeta, summarizeChanges, taxonomyMeta, validateAddOnly,
} from '../../layers/dcsn/server/utils/schemaOps'

const load = (n: string) => JSON.parse(readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), 'utf8'))
const single = () => load('single-array')
const cdict = () => load('collection-dict')
const carr = () => load('collection-array')

let n = 0
const genId = () => String(++n).padStart(8, '0')
const field = { key: 'subtitle', type: 'text', label: '副標題' }

const ok = (r: { after: any } | { errors: string[] }) => {
  if ('errors' in r) throw new Error(r.errors.join('; '))
  return r.after
}
const byKey = (list: any[], key: string) => list.find((b: any) => b.key === key)

describe('detectShape', () => {
  it('三種形狀', () => {
    expect(detectShape(single())).toBe('single-array')
    expect(detectShape(cdict())).toBe('collection-dict')
    expect(detectShape(carr(), 'collection')).toBe('collection-array')
    expect(() => detectShape({ foo: 1 })).toThrow('形狀')
  })
})

describe('applyChanges', () => {
  it('single：addField 同時加進 article[] 與頂層 blocks[] 同 key 區塊，既有 id 不變', () => {
    const before = single()
    const after = ok(applyChanges(before, [{ op: 'addField', location: 'article', blockKey: 'hero', field }], { genId }))
    const a = byKey(after.article, 'hero').fields
    const t = byKey(after.blocks, 'hero').fields
    for (const fs of [a, t]) {
      expect(fs).toHaveLength(2)
      expect(fs[1]).toMatchObject({ key: 'subtitle', type: 'text', label: '副標題', flexible: [], helper: '', placeholder: '', validation: {}, value: '' })
      expect(fs[1].id).toMatch(/^field-[0-9a-z]{8}$/)
    }
    expect(a[1].id).toBe(t[1].id)
    expect(a[0].id).toBe('field-cc22dd')
    expect(before).toEqual(single()) // 沒動到輸入
  })

  it('collection-array：addField 兩邊都加', () => {
    const after = ok(applyChanges(carr(), [{ op: 'addField', location: 'aside', blockKey: 'seo', field }], { kind: 'collection' }))
    expect(byKey(after.aside, 'seo').fields.map((f: any) => f.key)).toEqual(['og_image', 'subtitle'])
    expect(byKey(after.blocks, 'seo').fields.map((f: any) => f.key)).toEqual(['og_image', 'subtitle'])
  })

  it('collection-dict：addField 只加在 article.blocks 對應區塊，補 column 12', () => {
    const after = ok(applyChanges(cdict(), [{ op: 'addField', location: 'article', blockKey: 'body', field }]))
    expect(byKey(after.article.blocks, 'body').fields[1]).toEqual({ column: 12, key: 'subtitle', type: 'text', label: '副標題', value: '' })
    expect(after.blocks).toBeUndefined()
  })

  it('addBlock 到 single aside：頂層 blocks 新區塊 location = aside', () => {
    const after = ok(applyChanges(single(), [{ op: 'addBlock', location: 'aside', block: { key: 'extra', title: '額外', fields: [field] } }], { genId }))
    const a = byKey(after.aside, 'extra')
    const t = byKey(after.blocks, 'extra')
    expect(a).toMatchObject({ devShow: false, title: '額外' })
    expect(a.id).toMatch(/^block-[0-9a-z]{8}$/)
    expect(a.location).toBeUndefined()
    expect(t.location).toBe('aside')
    expect(t.id).toBe(a.id)
    expect(t.fields[0].id).toBe(a.fields[0].id)
  })

  it('addBlock 到 collection-dict：只加 {key, fields}，欄位補 column', () => {
    const after = ok(applyChanges(cdict(), [{ op: 'addBlock', location: 'aside', block: { key: 'extra', fields: [field] } }]))
    expect(byKey(after.aside.blocks, 'extra')).toEqual({ key: 'extra', fields: [{ column: 12, key: 'subtitle', type: 'text', label: '副標題', value: '' }] })
  })

  it('新 key 與既有重複 → errors（指出 key 與位置）', () => {
    const r = applyChanges(single(), [
      { op: 'addField', location: 'article', blockKey: 'hero', field: { key: 'heading', type: 'text', label: 'x' } },
      { op: 'addBlock', location: 'article', block: { key: 'hero', fields: [] } },
      { op: 'addField', location: 'article', blockKey: 'nope', field },
    ])
    expect('errors' in r && r.errors).toHaveLength(3)
    expect((r as any).errors[0]).toContain('heading')
    expect((r as any).errors[0]).toContain('hero')
    expect((r as any).errors[2]).toContain('nope')
  })

  it('reorder 少一個 key → errors；正確排列 → 順序改變且 key 全在', () => {
    const bad = applyChanges(single(), [{ op: 'reorder', location: 'article', blockKey: 'default', order: ['title'] }])
    expect('errors' in bad).toBe(true)
    const after = ok(applyChanges(single(), [{ op: 'reorder', location: 'article', blockKey: 'default', order: ['slug', 'title'] }]))
    expect(byKey(after.article, 'default').fields.map((f: any) => f.key)).toEqual(['slug', 'title'])
    expect(byKey(after.blocks, 'default').fields.map((f: any) => f.key)).toEqual(['slug', 'title'])
    expect(byKey(after.article, 'default').fields[1].id).toBe('field-9z8y7x')
  })

  it('reorder 區塊：article 順序與頂層 blocks 中同位置區塊一併重排；blocks 位置可整份重排', () => {
    const a1 = ok(applyChanges(single(), [{ op: 'reorder', location: 'article', order: ['hero', 'default'] }]))
    expect(a1.article.map((b: any) => b.key)).toEqual(['hero', 'default'])
    expect(a1.blocks.map((b: any) => b.key)).toEqual(['hero', 'default', 'post_meta'])
    const a2 = ok(applyChanges(single(), [{ op: 'reorder', location: 'blocks', order: ['post_meta', 'default', 'hero'] }]))
    expect(a2.blocks.map((b: any) => b.key)).toEqual(['post_meta', 'default', 'hero'])
    const d = ok(applyChanges(cdict(), [{ op: 'reorder', location: 'article', order: ['body', 'default'] }]))
    expect(d.article.blocks.map((b: any) => b.key)).toEqual(['body', 'default'])
    expect('errors' in applyChanges(cdict(), [{ op: 'reorder', location: 'blocks', order: [] }])).toBe(true)
  })
})

describe('validateAddOnly', () => {
  const added = () => ok(applyChanges(single(), [{ op: 'addField', location: 'article', blockKey: 'hero', field }]))

  it('只增 → []', () => {
    expect(validateAddOnly(single(), added())).toEqual([])
    expect(validateAddOnly(cdict(), ok(applyChanges(cdict(), [{ op: 'addBlock', location: 'aside', block: { key: 'x', fields: [field] } }])))).toEqual([])
  })

  it('刪欄位、改 type、改 validation、改 id、改形狀各自被抓到', () => {
    const del = single(); byKey(del.article, 'default').fields.pop()
    const v1 = validateAddOnly(single(), del)
    expect(v1.join('\n')).toContain('slug')
    expect(v1.join('\n')).toContain('default')

    const ty = single(); byKey(ty.article, 'default').fields[0].type = 'media'
    expect(validateAddOnly(single(), ty).join('\n')).toContain('type')

    const va = single(); byKey(va.article, 'default').fields[0].validation = {}
    expect(validateAddOnly(single(), va).join('\n')).toContain('validation')

    const id = single(); byKey(id.article, 'default').fields[0].id = 'field-zzzzzzzz'
    expect(validateAddOnly(single(), id).join('\n')).toContain('id')

    expect(validateAddOnly(single(), cdict()).join('\n')).toContain('形狀')
  })

  it('刪整個區塊、頂層 blocks 缺 location 也被抓到', () => {
    const del = single(); del.aside = []
    expect(validateAddOnly(single(), del).join('\n')).toContain('post_meta')
    const noLoc = added(); delete byKey(noLoc.blocks, 'hero').location
    expect(validateAddOnly(single(), noLoc).join('\n')).toContain('location')
  })
})

describe('summarizeChanges', () => {
  it('列出新增 key、欄位數前後、重排前後', () => {
    const before = single()
    const after = ok(applyChanges(before, [
      { op: 'addField', location: 'article', blockKey: 'hero', field },
      { op: 'addBlock', location: 'aside', block: { key: 'extra', fields: [field] } },
      { op: 'reorder', location: 'article', blockKey: 'default', order: ['slug', 'title'] },
    ]))
    const s = summarizeChanges(before, after)
    expect(s.addedKeys).toEqual(expect.arrayContaining(['article.hero.subtitle', 'aside.extra', 'aside.extra.subtitle']))
    expect(s.blockFieldCounts).toContainEqual({ location: 'article', blockKey: 'hero', before: 1, after: 2 })
    expect(s.blockFieldCounts).toContainEqual({ location: 'aside', blockKey: 'extra', before: 0, after: 1 })
    expect(s.reorders).toEqual([{ location: 'article', blockKey: 'default', before: ['title', 'slug'], after: ['slug', 'title'] }])
  })
})

describe('rebuildMeta / taxonomy', () => {
  const entry = { id: 'news', name: { en_US: 'News list', 'zh-TW': '新聞中心列表頁資料' }, icon: { a: 1 }, display_fields: ['title'], extra: 1 }
  it('collection 優先用單筆的 post_meta.name，name 原樣保留 map', () => {
    const item = { en_US: 'News', 'zh-TW': '新聞中心' }
    expect(rebuildMeta(entry, item)).toEqual({ id: 'news', name: item, icon: { a: 1 }, display_fields: ['title'] })
    expect(rebuildMeta(entry)).toEqual({ id: 'news', name: entry.name, icon: { a: 1 }, display_fields: ['title'] })
  })

  const tax = () => ({
    article: [],
    aside: [{ key: 'post_meta', fields: [
      { key: 'id', value: 'old_category' }, { key: 'name', value: { 'zh-TW': '舊' } },
      { key: 'max_selectable', value: '1' }, { key: 'layer', value: '1' },
    ] }],
  })
  it('cloneTaxonomy 只改四個 value', () => {
    const src = tax()
    const out: any = cloneTaxonomy(src, { categoryId: 'support_tag', name: { 'zh-TW': '支援標籤' }, maxSelectable: 0, layer: 1 })
    const f = Object.fromEntries(out.aside[0].fields.map((x: any) => [x.key, x.value]))
    expect(f).toEqual({ id: 'support_tag', name: { 'zh-TW': '支援標籤' }, max_selectable: '0', layer: '1' })
    expect(src).toEqual(tax())
    expect(() => cloneTaxonomy({ aside: [] }, { categoryId: 'a', name: {}, maxSelectable: 1, layer: 1 })).toThrow('post_meta')
  })
  it('taxonomyMeta 帶 related', () => {
    expect(taxonomyMeta({ categoryId: 'support_tag', name: { 'zh-TW': 'x' }, related: ['support'] }))
      .toEqual({ id: 'support_tag', name: { 'zh-TW': 'x' }, related: ['support'], icon: '', display_fields: [] })
  })
})

describe('審查修正（第 1 輪）', () => {
  const nested = () => {
    const s = single()
    const mk = () => [{ key: 'item', id: 'block-nn0001', fields: [
      { id: 'field-n1', key: 'img', type: 'media', validation: {}, value: '' },
      { id: 'field-n2', key: 'cap', type: 'text', validation: {}, value: '' },
    ] }]
    byKey(s.article, 'hero').fields[0].flexible = mk()
    byKey(s.blocks, 'hero').fields[0].flexible = mk()
    return s
  }

  it('巢狀 flexible：刪子欄位、改子欄位 type、改子欄位 validation 都被抓到', () => {
    expect(validateAddOnly(nested(), nested())).toEqual([])
    const del = nested(); byKey(del.article, 'hero').fields[0].flexible[0].fields.pop()
    expect(validateAddOnly(nested(), del).join('\n')).toContain('cap')
    const ty = nested(); byKey(ty.blocks, 'hero').fields[0].flexible[0].fields[0].type = 'text'
    const r = validateAddOnly(nested(), ty).join('\n')
    expect(r).toContain('img')
    expect(r).toContain('type')
    const va = nested(); byKey(va.article, 'hero').fields[0].flexible[0].fields[1].validation = { required: true }
    expect(validateAddOnly(nested(), va).join('\n')).toContain('validation')
    const gone = nested(); byKey(gone.article, 'hero').fields[0].flexible = []
    expect(validateAddOnly(nested(), gone).join('\n')).toContain('item')
  })

  it('addField：頂層同 key 區塊已有該欄位 → errors', () => {
    const s = single()
    byKey(s.blocks, 'hero').fields.push({ id: 'field-x', key: 'subtitle', type: 'text' })
    const r = applyChanges(s, [{ op: 'addField', location: 'article', blockKey: 'hero', field }])
    expect('errors' in r).toBe(true)
    expect((r as any).errors[0]).toContain('subtitle')
  })

  it('addBlock：頂層有同 key（不分 location）或另一側已有同 key → errors', () => {
    const r = applyChanges(single(), [{ op: 'addBlock', location: 'article', block: { key: 'post_meta', fields: [] } }])
    expect('errors' in r).toBe(true)
    const noLoc = single(); delete byKey(noLoc.blocks, 'hero').location
    expect('errors' in applyChanges(noLoc, [{ op: 'addBlock', location: 'aside', block: { key: 'hero', fields: [] } }])).toBe(true)
    expect('errors' in applyChanges(cdict(), [{ op: 'addBlock', location: 'article', block: { key: 'post_meta', fields: [] } }])).toBe(true)
  })

  it('validateAddOnly：既有頂層區塊的 location 被改 → 抓到', () => {
    const a = single(); byKey(a.blocks, 'post_meta').location = 'article'
    const r = validateAddOnly(single(), a).join('\n')
    expect(r).toContain('location')
    expect(r).toContain('post_meta')
  })

  describe('巢狀區塊重複 key／無 key 的配對', () => {
    const inst = (id: string | undefined, key: string | undefined, k: string, type = 'text') => ({
      ...(id ? { id } : {}), ...(key ? { key } : {}),
      fields: [{ id: `field-${k}`, key: k, type, validation: {}, value: '' }],
    })
    const withFlex = (items: unknown[]) => {
      const s = single()
      byKey(s.article, 'hero').fields[0].flexible = clone(items)
      byKey(s.blocks, 'hero').fields[0].flexible = clone(items)
      return s
    }
    const clone = (v: unknown) => JSON.parse(JSON.stringify(v))
    const dup = () => [inst('block-i', 'item', 'k1'), inst('block-i2', 'item', 'k2')]
    const nokey = () => [inst(undefined, undefined, 'k1'), inst(undefined, undefined, 'k2')]

    it('重複 key 的實例前後一樣 → []；沒有 key 的也是', () => {
      expect(validateAddOnly(withFlex(dup()), withFlex(dup()))).toEqual([])
      expect(validateAddOnly(withFlex(nokey()), withFlex(nokey()))).toEqual([])
    })
    it('刪掉第 2 個實例 → 違規（不是假的 id 錯誤）', () => {
      const r = validateAddOnly(withFlex(dup()), withFlex(dup().slice(0, 1))).join('\n')
      expect(r).toContain('不見了')
      expect(r).not.toContain('id 被改')
      expect(validateAddOnly(withFlex(nokey()), withFlex(nokey().slice(0, 1))).join('\n')).toContain('不見了')
    })
    it('第 2 個實例子欄位改 type → 違規；即使 id 被改成跟第 1 個相同也不漏', () => {
      const a = dup(); a[1]!.fields[0]!.type = 'media'
      expect(validateAddOnly(withFlex(dup()), withFlex(a)).join('\n')).toContain('k2')
      const b = dup(); b[1]!.fields[0]!.type = 'media'; b[1]!.id = 'block-i'
      expect(validateAddOnly(withFlex(dup()), withFlex(b)).join('\n')).toContain('k2')
    })
    it('id 不變但 key 改名或被拿掉 → 違規（含實例數減少）', () => {
      const renamed = dup(); renamed[1]!.key = 'renamed'
      const r1 = validateAddOnly(withFlex(dup()), withFlex(renamed)).join('\n')
      expect(r1).toContain('key 被改了')
      expect(r1).toContain('item')
      const dropped = dup(); delete (dropped[1] as any).key
      const r2 = validateAddOnly(withFlex(dup()), withFlex(dropped)).join('\n')
      expect(r2).toContain('key 被改了')
      expect(r2).toContain('實例數減少')
    })
    it('flexible 裡的非物件項目被刪掉 → 違規', () => {
      const r = validateAddOnly(withFlex([...dup(), 'x']), withFlex(dup())).join('\n')
      expect(r).toContain('flexible')
    })
  })
})

// 2026-12-11 SIT 實際 GET /dcsn/schema/collection/post（value 清空）：article／aside 是陣列＋頂層 blocks 帶 location，
// 跟 single 同構；有的區塊沒有 id（default、language、post_status、seo）、有的沒有 devShow。
describe('SIT 實際 schema（collection post）', () => {
  const sit = () => load('sit-collection-post')

  it('形狀是 collection-array', () => {
    expect(detectShape(sit(), 'collection')).toBe('collection-array')
  })

  it('addField 到沒有 id 的區塊（seo）：兩邊都加，validateAddOnly 通過', () => {
    const before = sit()
    const after = ok(applyChanges(before, [{ op: 'addField', location: 'aside', blockKey: 'seo', field }], { kind: 'collection', genId }))
    expect(byKey(after.aside, 'seo').fields.map((f: any) => f.key)).toEqual(['og_title', 'og_description', 'og_image', 'subtitle'])
    expect(byKey(after.blocks, 'seo').fields.map((f: any) => f.key)).toEqual(['og_title', 'og_description', 'og_image', 'subtitle'])
    expect(validateAddOnly(before, after)).toEqual([])
  })

  it('addBlock 到 article：頂層 blocks 新區塊 location = article，validateAddOnly 通過；摘要列出新 key', () => {
    const before = sit()
    const after = ok(applyChanges(before, [{ op: 'addBlock', location: 'article', block: { key: 'extra', title: '額外', fields: [field] } }], { kind: 'collection', genId }))
    expect(byKey(after.blocks, 'extra').location).toBe('article')
    expect(validateAddOnly(before, after)).toEqual([])
    expect(JSON.stringify(summarizeChanges(before, after))).toContain('extra')
  })

  it('沒改東西 → validateAddOnly 為 []', () => {
    expect(validateAddOnly(sit(), sit())).toEqual([])
  })
})

// 測試用的記憶體 repo：給 dcsn 各 service 的測試共用（站台、OAuth、快照、計畫……）。
import type { SiteDoc, SiteRepo } from '../../layers/dcsn/server/utils/sites'

export interface MemRepo<T extends { id: string }> {
  rows: T[]
  find(pred: (row: T) => boolean): T | null
  filter(pred?: (row: T) => boolean): T[]
  insert(row: Omit<T, 'id'>): T
  update(id: string, patch: Partial<T>): T | null
  remove(id: string): boolean
}

export function createMemRepo<T extends { id: string }>(prefix = 'id'): MemRepo<T> {
  const rows: T[] = []
  let n = 0
  return {
    rows,
    find: pred => rows.find(pred) ?? null,
    filter: (pred = () => true) => rows.filter(pred),
    insert(row) {
      const doc = { ...row, id: `${prefix}${++n}` } as T
      rows.push(doc)
      return doc
    },
    update(id, patch) {
      const i = rows.findIndex(r => r.id === id)
      if (i < 0) return null
      rows[i] = { ...rows[i]!, ...patch }
      return rows[i]!
    },
    remove(id) {
      const i = rows.findIndex(r => r.id === id)
      if (i < 0) return false
      rows.splice(i, 1)
      return true
    },
  }
}

export function memSiteRepo(): SiteRepo & { rows: SiteDoc[] } {
  const m = createMemRepo<SiteDoc>('site')
  return {
    rows: m.rows,
    findById: async id => m.find(r => r.id === id),
    findByKey: async key => m.find(r => r.key === key),
    list: async () => m.filter(),
    insert: async doc => m.insert({ ...doc, createdAt: new Date(), updatedAt: new Date() }),
    update: async (id, patch) => m.update(id, { ...patch, updatedAt: new Date() }),
  }
}

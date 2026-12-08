// 測試用的記憶體 repo：給 dcsn 各 service 的測試共用（站台、OAuth、快照、計畫……）。
import type { SiteDoc, SiteRepo } from '../../layers/dcsn/server/utils/sites'
import type { ClientDoc } from '../../layers/dcsn/server/utils/oauth/clients'
import type { DraftKey, DraftMarkDoc, DraftMarkRepo, SnapshotDoc, SnapshotRepo } from '../../layers/dcsn/server/utils/content'
import type { CodeDoc, OauthRepo, RequestDoc, TokenDoc } from '../../layers/dcsn/server/utils/oauth/token'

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

/** OAuth 四個 repo 的記憶體版。consume／markRotated 在第一個 await 之前就完成檢查與寫入，等同原子操作。 */
export function memOauthRepo(opts: { insertDelay?: boolean } = {}): OauthRepo & { clientRows: ClientDoc[], requestRows: RequestDoc[], codeRows: CodeDoc[], tokenRows: TokenDoc[] } {
  const clients = createMemRepo<ClientDoc>('cli')
  const requests = createMemRepo<RequestDoc>('req')
  const codes = createMemRepo<CodeDoc>('code')
  const tokens = createMemRepo<TokenDoc>('tok')
  return {
    clientRows: clients.rows,
    requestRows: requests.rows,
    codeRows: codes.rows,
    tokenRows: tokens.rows,
    clients: {
      insert: async doc => clients.insert({ ...doc, createdAt: new Date() }),
      findByClientId: async clientId => clients.find(r => r.clientId === clientId),
    },
    requests: {
      insert: async doc => requests.insert(doc),
      find: async (requestId, now) => requests.find(r => r.requestId === requestId && r.expiresAt > now),
      take: async (requestId, now) => {
        const r = requests.find(x => x.requestId === requestId && x.expiresAt > now)
        if (r) requests.remove(r.id)
        return r
      },
    },
    codes: {
      insert: async doc => codes.insert({ ...doc, usedAt: null }),
      consume: async (codeHash, now) => {
        const r = codes.find(c => c.codeHash === codeHash && c.usedAt === null && c.expiresAt > now)
        return r ? codes.update(r.id, { usedAt: now }) : null
      },
    },
    tokens: {
      insert: async (doc) => {
        if (opts.insertDelay) await new Promise(r => setTimeout(r, 0))
        return tokens.insert({ ...doc, createdAt: new Date(), rotatedAt: null, revokedAt: null, lastUsedAt: null })
      },
      findByHash: async hash => tokens.find(t => t.hash === hash),
      markRotated: async (hash, now) => {
        const r = tokens.find(t => t.hash === hash && t.kind === 'refresh' && t.rotatedAt === null && t.revokedAt === null && t.expiresAt > now)
        return r ? tokens.update(r.id, { rotatedAt: now }) : null
      },
      revokeGrant: async (grantId, now) => {
        for (const t of tokens.filter(x => x.grantId === grantId && x.revokedAt === null)) tokens.update(t.id, { revokedAt: now })
      },
      touch: async (hash, now) => {
        const r = tokens.find(t => t.hash === hash)
        if (r) tokens.update(r.id, { lastUsedAt: now })
      },
      listBySub: async sub => tokens.filter(t => t.sub === sub && t.revokedAt === null),
    },
  }
}

const sameKey = (r: { siteId: string, kind: string, contentId: string, itemId: string, lang: string }, k: DraftKey) =>
  r.siteId === k.siteId && r.kind === k.kind && r.contentId === k.id && r.itemId === (k.itemId ?? '') && r.lang === k.lang

export function memDraftMarkRepo(): DraftMarkRepo & { rows: DraftMarkDoc[] } {
  const m = createMemRepo<DraftMarkDoc>('mark')
  return {
    rows: m.rows,
    find: async key => m.find(r => sameKey(r, key)),
    upsert: async (key, value) => {
      const cur = m.find(r => sameKey(r, key))
      if (cur) m.update(cur.id, { ...value, updatedAt: new Date() })
      else m.insert({ siteId: key.siteId, kind: key.kind, contentId: key.id, itemId: key.itemId ?? '', lang: key.lang, ...value, updatedAt: new Date() })
    },
    remove: async (key) => {
      const cur = m.find(r => sameKey(r, key))
      if (cur) m.remove(cur.id)
    },
  }
}

export function memSnapshotRepo(): SnapshotRepo & { rows: SnapshotDoc[] } {
  const m = createMemRepo<SnapshotDoc>('snap')
  return {
    rows: m.rows,
    insert: async doc => m.insert({ ...doc, afterVersion: null, createdAt: new Date() }),
    setAfterVersion: async (id, version) => { m.update(id, { afterVersion: version }) },
    findById: async id => m.find(r => r.id === id),
  }
}

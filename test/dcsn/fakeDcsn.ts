// 臘腸狗（dcsn）假伺服器：測試用，後面的任務在 routes 表加路由即可。
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeUser { password: string; role: string; name?: string; tokenVersion?: number; failed?: number; lockedUntil?: number }

export interface FakeState {
  users: Record<string, FakeUser>
  languages: unknown
  contentList: unknown[]
  schemas: Record<string, unknown>
  singles: Record<string, unknown>
  collections: Record<string, unknown[]>
  media: unknown[]
  categories: unknown[]
  [key: string]: unknown
}

export interface FakeCall { method: string; path: string; query: Record<string, string>; body: unknown; headers: IncomingMessage['headers'] }

export interface FakeReq {
  method: string
  path: string
  query: Record<string, string>
  body: unknown
  headers: IncomingMessage['headers']
  /** 已驗證的登入者；沒帶或失效為 null */
  user: { username: string; user: FakeUser } | null
  params: Record<string, string>
}
export interface FakeRes { status: number; json?: unknown; /** 自己寫回應（串流測試用），設了就不再送 json/text */ raw?: (rs: ServerResponse) => void | Promise<void>; text?: string; headers?: Record<string, string>; delay?: number }
export interface FakeCtx { state: FakeState; now: () => number; send: (status: number, json: unknown) => FakeRes }
export type FakeHandler = (req: FakeReq, ctx: FakeCtx) => FakeRes | Promise<FakeRes | undefined> | undefined

export interface FakeDcsn {
  base: string
  state: FakeState
  calls: FakeCall[]
  close(): Promise<void>
}

export interface FakeOpts extends Partial<Omit<FakeState, 'users'>> {
  users?: Record<string, { password: string; role: string; name?: string }>
  now?: () => number
  /** 模擬新版臘腸狗：登入只發 admin_session cookie（不回 token）、只認 cookie、寫入要帶 X-CMS-Request: 1 */
  cookieAuth?: boolean
  /** 模擬開了兩步驟驗證：帳密正確也只回 requires_2fa */
  twoFactor?: boolean
  /** 額外路由（method + path 樣式，如 'GET /dcsn/single/:id'） */
  routes?: Record<string, FakeHandler>
}

/** 壞掉的 POST 污染後的 schema：之後 GET 回 400。 */
export const POLLUTED = Symbol('polluted')

const LOCK_AFTER = 5
const LOCK_MS = 30 * 60_000

function compile(pattern: string) {
  const [method, path] = pattern.split(' ') as [string, string]
  const names: string[] = []
  const re = new RegExp('^' + path.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)' }) + '$')
  return { method, re, names }
}

function parseMultipart(raw: Buffer, contentType: string) {
  const boundary = /boundary=(.+)$/.exec(contentType)?.[1] ?? ''
  const text = raw.toString('latin1')
  const headEnd = text.indexOf('\r\n\r\n')
  const head = Buffer.from(text.slice(0, headEnd), 'latin1').toString('utf8')
  const dataStart = headEnd + 4
  const dataEnd = text.lastIndexOf(`\r\n--${boundary}--`)
  return {
    contentType,
    field: /name="([^"]*)"/.exec(head)?.[1] ?? '',
    filename: /filename="([^"]*)"/.exec(head)?.[1] ?? '',
    fileContentType: /Content-Type: ([^\r\n]+)/i.exec(head)?.[1] ?? '',
    data: raw.subarray(dataStart, dataEnd),
  }
}

export async function startFakeDcsn(opts: FakeOpts = {}): Promise<FakeDcsn> {
  const now = opts.now ?? (() => Date.now())
  const state: FakeState = {
    languages: { defaultLanguage: 'zh-TW', list: [{ label: '繁體中文', value: 'zh-TW' }] },
    contentList: [], schemas: {}, singles: {}, collections: {}, media: [], categories: [],
    ...opts,
    users: Object.fromEntries(Object.entries(opts.users ?? {}).map(([k, u]) => [k, { tokenVersion: 0, failed: 0, ...u }])),
  }
  delete (state as Record<string, unknown>).now
  delete (state as Record<string, unknown>).routes
  const cookieAuth = !!opts.cookieAuth
  const twoFactor = !!opts.twoFactor
  delete (state as Record<string, unknown>).cookieAuth
  delete (state as Record<string, unknown>).twoFactor
  const calls: FakeCall[] = []

  const send = (status: number, json: unknown): FakeRes => ({ status, json })
  const authUser = (headers: IncomingMessage['headers']) => {
    const raw = cookieAuth
      ? /(?:^|;\s*)admin_session=([^;]+)/.exec(headers.cookie ?? '')?.[1]
      : /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1]
    const t = /^fake\.(.+)\.(\d+)$/.exec(raw ?? '')
    const u = t && state.users[t[1]!]
    return u && u.tokenVersion === Number(t![2]) ? { username: t![1]!, user: u } : null
  }

  const builtin: Record<string, FakeHandler> = {
    'POST /dcsn/login': (req, ctx) => {
      const b = (req.body ?? {}) as Record<string, string>
      const u = state.users[b.username ?? '']
      if (u?.lockedUntil && u.lockedUntil > ctx.now()) {
        return ctx.send(423, { error: 'account_locked', locked_until: new Date(u.lockedUntil).toISOString(), remain_minutes: Math.ceil((u.lockedUntil - ctx.now()) / 60_000) })
      }
      if (!u || u.password !== b.password) {
        if (u) {
          u.failed = (u.failed ?? 0) + 1
          if (u.failed >= LOCK_AFTER) { u.lockedUntil = ctx.now() + LOCK_MS; u.failed = 0 }
        }
        return ctx.send(401, { error: 'invalid_credentials' })
      }
      u.failed = 0
      u.lockedUntil = undefined
      if (twoFactor) return ctx.send(200, { requires_2fa: true, challenge_id: 'c1', expires_in: 600, email: 'd***@example.test' })
      u.tokenVersion = (u.tokenVersion ?? 0) + 1
      const token = `fake.${b.username}.${u.tokenVersion}`
      const who = { name: u.name ?? b.username, role: u.role, email: `${b.username}@example.test`, language: 'zh-TW' }
      if (cookieAuth) return { status: 200, json: { success: true, ...who }, headers: { 'Set-Cookie': `admin_session=${token}; Path=/dcsn; Max-Age=86400; HttpOnly; SameSite=Lax` } }
      return ctx.send(200, { token, ...who })
    },
    'GET /dcsn/get_login_user': (req, ctx) => {
      if (!req.user) return ctx.send(401, { error: 'unauthorized' })
      return ctx.send(200, { username: req.user.username, name: req.user.user.name ?? req.user.username, role: req.user.user.role })
    },
  }
  // 讀取類 API（Task 8）：資料來自 state，沒登入一律 401；測試可用 opts.routes 蓋掉。
  const authed = (h: FakeHandler): FakeHandler => (req, ctx) => (req.user ? h(req, ctx) : ctx.send(401, { error: 'unauthorized' }))
  // GET 回來的分類是簡寫 {category_x: {selected}}，POST 要完整區塊（endpoints.md「Category 欄位」）：fake 照 docs 把完整區塊轉成簡寫再回。
  const shortAside = (aside: unknown): unknown => (Array.isArray(aside)
    ? aside.map((b) => {
        const o = b as { key?: string, fields?: { key?: string, type?: string, value?: unknown }[] }
        const f = o?.fields?.find(x => x.type === 'category' && x.key === 'selected')
        return typeof o?.key === 'string' && o.key.startsWith('category_') && f ? { [o.key]: { selected: f.value } } : b
      })
    : aside)
  const shorthandCategories = (item: unknown): unknown => {
    const o = item as { aside?: unknown, draft?: { aside?: unknown } | null }
    return { ...o, aside: shortAside(o.aside), ...(o.draft && typeof o.draft === 'object' ? { draft: { ...o.draft, aside: shortAside(o.draft.aside) } } : {}) }
  }
  const reads: Record<string, FakeHandler> = {
    'GET /dcsn/settings/language': authed((_r, ctx) => ctx.send(200, state.languages)),
    'GET /dcsn/getcontentlist': authed((_r, ctx) => ctx.send(200, state.contentList)),
    'GET /dcsn/schema/:type/:id': authed((req, ctx) => {
      const s = state.schemas[`${req.params.type}/${req.params.id}`]
      if (s === POLLUTED) return ctx.send(400, { error: 'unexpected end of JSON input' })
      return s === undefined ? ctx.send(404, { error: 'not_found' }) : ctx.send(200, s)
    }),
    'GET /dcsn/single/:id': authed((req, ctx) => {
      const s = state.singles[`${req.params.id}/${req.query.lang ?? ''}`]
      return s === undefined ? ctx.send(404, { error: 'not_found' }) : ctx.send(200, s)
    }),
    'GET /dcsn/collection/:id': authed((req, ctx) => {
      const raw = state.collections[req.params.id!]
      if (!raw) return ctx.send(404, { error: 'not_found' })
      // 條目有 language 時才依 lang 篩（schema 計畫的 meta 重建會逐語系讀第一筆）
      const all = raw.filter(i => (i as { language?: unknown }).language === undefined || (i as { language?: unknown }).language === req.query.lang)
      const limit = Number(req.query.limit ?? 50)
      const page = Number(req.query.page ?? 1)
      const data: Record<string, unknown> = { contentList: all.slice((page - 1) * limit, page * limit) }
      if (state.collectionTotals === 'null') data.total = null
      else if (state.collectionTotals !== false) data.total = all.length
      return ctx.send(200, { data })
    }),
    'GET /dcsn/collection/:id/:itemId': authed((req, ctx) => {
      const item = (state.collections[req.params.id!] ?? []).find(i => (i as { id?: string }).id === req.params.itemId)
      return item ? ctx.send(200, shorthandCategories(item)) : ctx.send(404, { error: 'not_found' })
    }),
    'GET /dcsn/media': authed((req, ctx) => {
      if (!req.query.page || !req.query.limit) return ctx.send(400, { error: 'error.parameters_fail' })
      const limit = Number(req.query.limit)
      const page = Number(req.query.page)
      return ctx.send(200, { currentPage: page, metaList: state.media.slice((page - 1) * limit, page * limit), total: state.media.length, totalPages: Math.ceil(state.media.length / limit) })
    }),
    'GET /dcsn/category/:categoryId/:type/tree': authed((_r, ctx) => ctx.send(200, state.categories)),
  }
  // 寫入類 API（Task 9）。形狀依 ~/.claude/skills/dcsn-cms-upload/endpoints.md：
  //  - single：POST /dcsn/single/{id}?lang 存草稿、POST /dcsn/review/single/{id}?lang 發布（body 同存草稿）。
  //  - collection：POST .../create 只建空殼（body 要帶含 default.slug 的 article，否則 400；slug 撞到既有條目被拒），
  //    POST .../{itemId} 寫內容，POST /dcsn/review/collection/{id}/{itemId} 發布。
  //  - version 不符回 409；state.conflictOnce 設為 n 時，接下來 n 次寫入先把 version +1（模擬別人剛存過）再回 409。
  //  - state.relationMode：'translation_id'（新版，預設）帶 language_relation 會 400；'language_relation'（舊版）要求 language_relation 是 map。
  //  - 每次 create 的起訖時間記在 state.createLog，測試用來確認沒有並行。
  const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
  const defaultFields = (article: unknown): unknown[] => {
    const blocks = Array.isArray(article) ? article : (article as { blocks?: unknown[] } | null)?.blocks
    const block = (Array.isArray(blocks) ? blocks : []).find(b => (b as { key?: string })?.key === 'default') as { fields?: unknown[] } | undefined
    return block?.fields ?? []
  }
  const slugOf = (article: unknown): string => {
    const f = defaultFields(article).find(x => (x as { key?: string }).key === 'slug') as { value?: unknown } | undefined
    return typeof f?.value === 'string' ? f.value : ''
  }
  const relationError = (body: Record<string, unknown>): string | null => {
    if (state.relationMode === 'language_relation') {
      const r = body.language_relation
      return r && typeof r === 'object' && !Array.isArray(r) ? null : 'language_relation data is not a map'
    }
    return 'language_relation' in body ? 'language_relation is no longer supported; use translation_id' : null
  }
  type Stored = { id?: string, version: number, article?: unknown, aside?: unknown, blocks?: unknown, draft?: unknown, [k: string]: unknown }
  const save = (item: Stored | undefined, req: FakeReq, ctx: FakeCtx, review: boolean): FakeRes => {
    if (!item) return ctx.send(404, { error: 'not_found' })
    const body = (req.body ?? {}) as Record<string, unknown>
    if (typeof state.conflictOnce === 'number' && state.conflictOnce > 0) {
      state.conflictOnce -= 1
      item.version += 1
      if (typeof state.onConflict === 'function') (state.onConflict as (i: Stored) => void)(item)
      return ctx.send(409, { error: 'version_conflict' })
    }
    if (body.version !== item.version) return ctx.send(409, { error: 'version_conflict' })
    // review 這支不擋 language_relation（endpoints.md「改既有單筆時 language_relation 不能是 null」），只有存草稿會擋
    const bad = review ? null : relationError(body)
    if (bad) return ctx.send(400, { error: bad })
    const content = { article: body.article, aside: body.aside, ...(body.blocks !== undefined ? { blocks: body.blocks } : {}) }
    if (review) {
      Object.assign(item, content)
      item.draft = null
    } else {
      item.draft = { ...content, updated_at: new Date(ctx.now()).toISOString() }
    }
    item.version += 1
    if (!review && typeof state.afterSave === 'function') (state.afterSave as (i: Stored) => void)(item)
    if (review && typeof state.afterReview === 'function') (state.afterReview as (i: Stored) => void)(item)
    return review ? { status: 200, text: 'reviewed successfully!' } : ctx.send(200, { message: 'ok' })
  }
  const single = (req: FakeReq) => state.singles[`${req.params.id}/${req.query.lang ?? ''}`] as Stored | undefined
  const collItem = (req: FakeReq) => (state.collections[req.params.id!] ?? []).find(i => (i as Stored).id === req.params.itemId) as Stored | undefined
  const writes: Record<string, FakeHandler> = {
    'POST /dcsn/collection/:id/create': authed(async (req, ctx) => {
      const all = state.collections[req.params.id!]
      if (!all) return ctx.send(404, { error: 'not_found' })
      const start = ctx.now()
      await sleep(Number(state.createDelayMs ?? 0))
      ;(state.createLog as { start: number, end: number }[] | undefined ?? (state.createLog = [])).push({ start, end: Date.now() })
      if (req.body === undefined) return ctx.send(400, { error: 'EOF' })
      const slug = slugOf((req.body as { article?: unknown }).article)
      if (!slug) return ctx.send(400, { error: 'slug is required' })
      const summarySlug = (i: unknown) => slugOf((i as Stored).article) || String((i as { slug?: string }).slug ?? '')
      if (all.some(i => summarySlug(i) === slug)) return ctx.send(400, { error: 'slug_exists' })
      const id = `c${all.length + 1}`
      all.push({ id, version: 0, language: req.query.lang, translation_id: `tr-${id}`, language_relation: null, article: { blocks: [] }, aside: [], draft: null, slug } as Stored)
      return ctx.send(200, { id, lang: req.query.lang })
    }),
    'POST /dcsn/collection/:id/:itemId': authed((req, ctx) => save(collItem(req), req, ctx, false)),
    'POST /dcsn/single/:id': authed((req, ctx) => save(single(req), req, ctx, false)),
    'POST /dcsn/review/single/:id': authed((req, ctx) => save(single(req), req, ctx, true)),
    'POST /dcsn/review/collection/:id/:itemId': authed((req, ctx) => save(collItem(req), req, ctx, true)),
  }
  // 媒體與分類節點（Task 10）。形狀依 endpoints.md：
  //  - POST /dcsn/media/upload：multipart 欄位名只認 `file`（其他名稱 400 error.media_not_found，見「Media 庫」一節），
  //    成功回完整 media 物件 {_id, alt, dimensions, ext, name, path, size, thumbnail_path, upload_time, upload_user}。
  //  - POST /dcsn/category/{categoryId}/{related}?lang：body {name, slug, order, customFields, parentId?}，回 201 {data:{id}}（schema-fields.md「第 2 步」）。
  const media: Record<string, FakeHandler> = {
    'POST /dcsn/media/upload': authed((req, ctx) => {
      const b = req.body as { field?: string, filename?: string, data?: Buffer } | null
      if (!b || typeof b !== 'object' || b.field !== 'file' || !b.data?.length) return ctx.send(400, { error: 'error.media_not_found' })
      const n = state.media.length + 1
      const dot = (b.filename ?? '').lastIndexOf('.')
      const ext = dot >= 0 ? (b.filename ?? '').slice(dot + 1).toLowerCase() : ''
      const name = `m${n}`
      const obj = {
        _id: `media-${n}`, alt: '', dimensions: { width: 10, height: 10 }, ext, name,
        path: `/api/files/${name}.${ext}`, size: b.data.length, thumbnail_path: `/api/files/thumbnails/${name}.${ext}`,
        upload_time: new Date(ctx.now()).toISOString(), upload_user: req.user!.username,
      }
      state.media.unshift(obj) // 後台媒體列表新的在前
      // state.uploadShape：模擬不同版本後台的回應（2026-12-11 SIT 不是回單一物件；後台前端照 id 陣列、{ids}、{data|list|items|metaList|result} 讀）
      switch (state.uploadShape) {
        case 'ids': return ctx.send(200, [obj._id])
        case 'idsObj': return ctx.send(200, { ids: [obj._id] })
        case 'dataArr': return ctx.send(200, { data: [obj] })
        case 'nested': return ctx.send(200, { result: { list: [obj._id] } })
        case 'garbage': return ctx.send(200, { ok: true })
        default: return ctx.send(200, obj)
      }
    }),
    'POST /dcsn/category/:categoryId/:type': authed((req, ctx) => {
      const b = (req.body ?? {}) as { name?: unknown, slug?: unknown, order?: unknown, parentId?: unknown }
      if (typeof b.name !== 'string' || !b.name || typeof b.slug !== 'string' || !b.slug) return ctx.send(400, { error: 'name and slug are required' })
      // 測試可以把 state.categories 換成 SIT 形狀 {data:[…]}，這時只回 id、不改樹
      const list = Array.isArray(state.categories) ? state.categories : null
      const id = `node-${(list?.length ?? 0) + 1}`
      list?.push({ id, slug: b.slug, name: b.name, order: b.order, parentId: b.parentId ?? null })
      return ctx.send(201, { data: { id } })
    }),
  }
  // schema 寫入（Task 12）。形狀依 schema-fields.md：
  //  - POST /dcsn/schema/{type}/{id} 是整份覆蓋、逐字原樣存入；body 要 {schema, meta}，成功回 {"message":"Schema saved successfully"}。
  //  - 漏 wrapper、漏 meta 或空 body → 500，而且污染既有 schema（之後 GET 回 400 unexpected end of JSON input）。
  //  - category 註冊後出現在 getcontentlist 的 category 區（meta.related 是綁定的集合）；single／collection 的 meta 會改掉 getcontentlist 的名稱等欄位。
  //  - state.schemaCorruptNext = n：接下來 n 次 POST 存進去的 schema 少一個欄位（模擬寫壞）。
  const upsertEntry = (type: string, meta: Record<string, unknown>) => {
    const list = state.contentList as unknown
    const entry = { id: meta.id, name: meta.name, icon: meta.icon, display_fields: meta.display_fields, ...(type === 'category' ? { related: meta.related } : {}) }
    if (Array.isArray(list)) {
      const i = list.findIndex(e => (e as { id?: unknown, type?: unknown }).id === meta.id && (e as { type?: unknown }).type === type)
      if (i >= 0) list[i] = { ...(list[i] as object), ...entry }
      else list.push({ ...entry, type })
      return
    }
    const obj = (list && typeof list === 'object' ? list : (state.contentList = {} as unknown as unknown[])) as Record<string, unknown[]>
    const arr = obj[type] ?? (obj[type] = [])
    const i = arr.findIndex(e => (e as { id?: unknown }).id === meta.id)
    if (i >= 0) arr[i] = { ...(arr[i] as object), ...entry }
    else arr.push(entry)
  }
  const dropOneField = (schema: unknown) => {
    const s = schema as { article?: unknown }
    const list = Array.isArray(s.article) ? s.article : (s.article as { blocks?: unknown[] } | undefined)?.blocks
    const block = (list ?? []).find(b => ((b as { fields?: unknown[] }).fields?.length ?? 0) > 0) as { fields: unknown[] } | undefined
    block?.fields.pop()
  }
  const schemaWrites: Record<string, FakeHandler> = {
    'POST /dcsn/schema/:type/:id': authed((req, ctx) => {
      const key = `${req.params.type}/${req.params.id}`
      const b = req.body as { schema?: unknown, meta?: unknown } | null | undefined
      const meta = b?.meta as Record<string, unknown> | undefined
      if (!b || typeof b !== 'object' || !b.schema || typeof b.schema !== 'object' || !meta || typeof meta !== 'object') {
        state.schemas[key] = POLLUTED
        return ctx.send(500, { error: 'internal server error' })
      }
      const stored = structuredClone(b.schema)
      if (typeof state.schemaCorruptNext === 'number' && state.schemaCorruptNext > 0) {
        state.schemaCorruptNext -= 1
        dropOneField(stored)
      }
      state.schemas[key] = stored
      // state.ignoreMetaNext = n：接下來 n 次 POST 不更新 getcontentlist（模擬後台沒套用 meta）
      if (typeof state.ignoreMetaNext === 'number' && state.ignoreMetaNext > 0) state.ignoreMetaNext -= 1
      else upsertEntry(req.params.type!, meta)
      return ctx.send(200, { message: 'Schema saved successfully' })
    }),
  }
  const routes = Object.entries({ ...builtin, ...reads, ...writes, ...media, ...schemaWrites, ...(opts.routes ?? {}) }).map(([k, h]) => ({ ...compile(k), h }))

  const server = createServer(async (rq: IncomingMessage, rs: ServerResponse) => {
    const chunks: Buffer[] = []
    for await (const c of rq) chunks.push(c as Buffer)
    const raw = Buffer.concat(chunks)
    const url = new URL(rq.url ?? '/', 'http://x')
    const ct = rq.headers['content-type'] ?? ''
    let body: unknown = undefined
    if (raw.length) {
      if (ct.startsWith('application/json')) { try { body = JSON.parse(raw.toString('utf8')) } catch { body = null } }
      else if (ct.startsWith('application/x-www-form-urlencoded')) body = Object.fromEntries(new URLSearchParams(raw.toString('utf8')))
      else if (ct.startsWith('multipart/form-data')) body = parseMultipart(raw, ct)
    }
    const query = Object.fromEntries(url.searchParams)
    const method = rq.method ?? 'GET'
    calls.push({ method, path: url.pathname, query, body, headers: rq.headers })
    let out: FakeRes = { status: 404, json: { error: 'not_found' } }
    const csrfFail = cookieAuth && !['GET', 'HEAD', 'OPTIONS'].includes(method) && rq.headers['x-cms-request'] !== '1'
    if (csrfFail) out = { status: 403, json: { error: 'error.forbidden' } }
    else for (const r of routes) {
      const m = r.method === method && r.re.exec(url.pathname)
      if (!m) continue
      const params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1]!)]))
      const res = await r.h({ method, path: url.pathname, query, body, headers: rq.headers, user: authUser(rq.headers), params }, { state, now, send })
      if (res) out = res
      break
    }
    if (out.raw) { await out.raw(rs); return }
    if (out.delay) await new Promise(r => setTimeout(r, out.delay))
    if (rs.destroyed) return
    const payload = out.text ?? (out.json === undefined ? '' : JSON.stringify(out.json))
    rs.writeHead(out.status, { ...(out.text === undefined ? { 'Content-Type': 'application/json' } : {}), ...out.headers })
    rs.end(payload)
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return {
    base: `http://127.0.0.1:${port}`,
    state,
    calls,
    close: () => new Promise<void>((res) => { server.closeAllConnections(); server.close(() => res()) }),
  }
}

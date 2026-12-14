// 媒體與分類節點工具：upload_media_from_url、upload_dropped_media、create_category_node。
// 任何由 AI 帶進來的路徑片段（categoryId、collection）都要 encodeURIComponent；語系只走 query，且必須在站台語系清單裡。
// 操作紀錄只放 id、檔名、大小、類型，不放檔案內容，也不放來源網址（網址可能帶 token）。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { AuditInput } from '../../../../../../server/utils/audit'
import { DcsnHttpError } from '../../http'
import { fetchPublicImage, isRecentDrop, MediaFetchError, readOwnDrop, RECENT_DROP_MINUTES, uploadToDcsn, viewOf, type DropDoc, type MediaObject } from '../../media'
import type { DcsnSession } from '../../session'
import { assertDcsnAuditReady } from '../../sites'
import { ToolError, cmsCall, runTool, type McpContext } from '../context'
import { assertLang } from './read'

const enc = encodeURIComponent
const SITE = z.string().min(1).describe('站台代號（key），由 list_sites 取得')
const ALT = z.string().max(300).optional().describe('替代文字（alt），給圖片的說明；會放在回傳的 media 物件裡')

const errorCodeOf = (e: unknown): string => {
  if (e instanceof MediaFetchError) return e.code
  if (e instanceof DcsnHttpError) return e.code
  return e instanceof ToolError ? 'tool_error' : 'unknown'
}

/** 寫入前先確認操作紀錄可寫；成功或失敗都記一筆。 */
async function audited(
  ctx: McpContext,
  action: Extract<AuditInput['action'], 'dcsn.media.upload' | 'dcsn.category.create'>,
  target: string,
  run: () => Promise<{ result: unknown, changes?: AuditInput['changes'] }>,
): Promise<unknown> {
  try {
    await assertDcsnAuditReady(ctx.deps)
  } catch {
    throw new ToolError('操作紀錄暫時無法寫入，為了安全先不執行這個操作，請稍後再試。')
  }
  const common = { actor: ctx.user, module: 'dcsn', ip: ctx.ip, action, target }
  let out: Awaited<ReturnType<typeof run>>
  try {
    out = await run()
  } catch (e) {
    await ctx.deps.audit({ ...common, result: 'error', errorCode: errorCodeOf(e) })
    throw e
  }
  await ctx.deps.audit({ ...common, result: 'ok', ...(out.changes ? { changes: out.changes } : {}) })
  return out.result
}

const mediaChanges = (m: MediaObject, file: { filename: string, contentType: string, size: number }): AuditInput['changes'] => ({
  mediaId: [null, m._id], filename: [null, file.filename], contentType: [null, file.contentType], size: [null, file.size],
})

/** 用上傳區的一個檔案上傳到站台；成功後記下這個站台（記失敗不影響上傳結果）。 */
async function uploadDrop(ctx: McpContext, siteKey: string, session: DcsnSession, code: string, alt?: string): Promise<{ drop: DropDoc, media: MediaObject }> {
  let drop: DropDoc | undefined
  const media = await audited(ctx, 'dcsn.media.upload', `${siteKey}/media`, async () => {
    const got = await readOwnDrop(ctx.deps, ctx.user.sub, code)
    drop = got.drop
    const m = await uploadToDcsn(session, { filename: got.drop.filename, contentType: got.drop.contentType, data: got.data })
    return {
      result: alt ? { ...m, alt } : m,
      changes: { ...mediaChanges(m, { filename: got.drop.filename, contentType: got.drop.contentType, size: got.data.length }), dropCode: [null, got.drop.code] },
    }
  }) as MediaObject
  try { await ctx.deps.drops.markUploaded(drop!.id, siteKey) } catch { /* 只影響之後判斷新舊，不影響這次上傳 */ }
  return { drop: drop!, media }
}

const uploadsUrl = (ctx: McpContext): string => `${ctx.origin}/dcsn/uploads`

export function registerMediaTools(server: McpServer, ctx: McpContext): void {
  server.registerTool('upload_media_from_url', {
    title: '從網址上傳媒體',
    description: '把一個公開網址上的圖片或 PDF（JPG、PNG、WebP、GIF、SVG、PDF，20MB 以內）下載後上傳到站台的媒體庫。只能抓公開網路上的網址，內網、本機位址會被擋。SVG 只接受一般圖形（不能有 script、事件屬性、動畫、連結、外部網址或外部樣式），被拒絕時錯誤訊息會說原因，請改用 PNG。回傳完整的 media 物件（_id、name、path、alt 等），可以直接放進內容的 media 欄位 value 陣列。這會在媒體庫新增一個檔案。',
    inputSchema: { site: SITE, url: z.string().min(1).max(2000).describe('公開的圖片或 PDF 網址（http 或 https）'), alt: ALT },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  }, ({ site, url, alt }) => runTool(async () => {
    const { site: s, session } = await ctx.sites.resolve(site)
    // 目標路徑在抓到檔案前不知道檔名，先用站台代號；結果的檔名放 changes
    return audited(ctx, 'dcsn.media.upload', `${s.key}/media`, async () => {
      const file = await fetchPublicImage(url)
      const media = await uploadToDcsn(session, file)
      return {
        result: alt ? { ...media, alt } : media,
        changes: mediaChanges(media, { filename: file.filename, contentType: file.contentType, size: file.data.length }),
      }
    })
  }))

  server.registerTool('upload_dropped_media', {
    title: '上傳「上傳區」的檔案',
    description: 'PM 把檔案丟到 console 的「臘腸狗 MCP › 上傳區」會拿到 6 碼代碼（例如 ABC234）。用這個代碼把檔案上傳到站台的媒體庫。只能用自己上傳的代碼，代碼 7 天後失效；找不到、過期或不是本人的代碼都只會回「找不到這個代碼」。回傳完整的 media 物件，可以直接放進內容的 media 欄位 value 陣列。這會在媒體庫新增一個檔案。',
    inputSchema: { site: SITE, code: z.string().min(1).max(20).describe('上傳區的 6 碼代碼，不分大小寫'), alt: ALT },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, ({ site, code, alt }) => runTool(async () => {
    const { site: s, session } = await ctx.sites.resolve(site)
    return (await uploadDrop(ctx, s.key, session, code, alt)).media
  }))

  // 2026-12-14 Les 決定：PM 不用複製代碼。AI 給上傳區連結，PM 丟完說「丟好了」，AI 呼叫 upload_recent_drops。
  server.registerTool('list_my_drops', {
    title: '列出我在上傳區的檔案',
    description: `列出這位 PM 自己丟在 console「臘腸狗 MCP › 上傳區」、還沒過期的檔案（代碼、檔名、大小、上傳時間、已經傳到哪些站台，recent 表示 ${RECENT_DROP_MINUTES} 分鐘內丟的），並附上上傳區的連結 uploadUrl。PM 要放新圖時，把 uploadUrl 給 PM，請他丟完回來說「丟好了」，再呼叫 upload_recent_drops；不用請 PM 複製代碼。上傳區只能在公司網路開。`,
    inputSchema: {},
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, () => runTool(async () => {
    const now = new Date()
    const drops = await ctx.deps.drops.listByOwner(ctx.user.sub, now)
    return { uploadUrl: uploadsUrl(ctx), drops: drops.map(d => ({ ...viewOf(d), recent: isRecentDrop(d, now) })) }
  }))

  server.registerTool('upload_recent_drops', {
    title: '上傳剛丟到上傳區的檔案',
    description: `PM 說「丟好了」時用：把這位 PM 在 ${RECENT_DROP_MINUTES} 分鐘內丟到上傳區、還沒傳到這個站台的檔案全部上傳到站台媒體庫，回傳每個檔案的檔名與完整 media 物件（可以直接放進內容的 media 欄位 value 陣列），以及上傳失敗的檔案。更早丟的檔案不會自動上傳（olderNotUploaded 是數量），要用的話先用 list_my_drops 列給 PM 選，再用 upload_dropped_media 傳。上傳後請告訴 PM 傳了哪幾個檔。這會在媒體庫新增檔案。`,
    inputSchema: { site: SITE },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, ({ site }) => runTool(async () => {
    const { site: s, session } = await ctx.sites.resolve(site)
    const now = new Date()
    const pending = (await ctx.deps.drops.listByOwner(ctx.user.sub, now)).filter(d => !(d.uploadedTo ?? []).includes(s.key))
    const recent = pending.filter(d => isRecentDrop(d, now)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    const uploaded: { code: string, filename: string, media: MediaObject }[] = []
    const failed: { code: string, filename: string, error: string }[] = []
    for (const d of recent) {
      try {
        const { media } = await uploadDrop(ctx, s.key, session, d.code)
        uploaded.push({ code: d.code, filename: d.filename, media })
      } catch (e) {
        if (e instanceof DcsnHttpError && e.code === 'NETWORK') throw e
        failed.push({ code: d.code, filename: d.filename, error: e instanceof ToolError ? e.message : '上傳失敗，請稍後再試。' })
      }
    }
    const olderNotUploaded = pending.length - recent.length
    return {
      uploaded, failed, olderNotUploaded,
      ...(recent.length ? {} : { note: `最近 ${RECENT_DROP_MINUTES} 分鐘沒有新丟、還沒傳到這個站的檔案。請 PM 到上傳區丟檔：${uploadsUrl(ctx)}` }),
    }
  }))

  server.registerTool('create_category_node', {
    title: '新增分類節點',
    description: '在某個分類維度（categoryId）底下、某個集合（collection）新增一個分類或標籤節點。先用 list_categories 看現有的節點，避免重複。lang 必須是 site_overview 列出的語系；slug 只能用英數字、底線與連字號，前台網址會用到，建了之後不要亂改。回傳新節點的 id，寫入集合內容的分類欄位時要用。這會直接在後台新增節點（不需要發布）。',
    inputSchema: {
      site: SITE,
      categoryId: z.string().min(1).describe('分類維度 id，由 site_overview 或 list_categories 取得'),
      collection: z.string().min(1).describe('分類綁定的集合 id'),
      lang: z.string().min(1).describe('語系，必須是 site_overview 列出的值'),
      name: z.string().min(1).max(100).describe('顯示名稱'),
      slug: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/, 'slug 只能用英數字、底線與連字號').describe('網址用的代稱（slug）'),
      order: z.number().int().min(0).optional().describe('排序，數字小的在前；不給就排到同一層的最後'),
      parentId: z.string().min(1).optional().describe('父節點 id；不給就是最上層'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, ({ site, categoryId, collection, lang, name, slug, order, parentId }) => runTool(async () => {
    const { site: s, session } = await ctx.sites.resolve(site)
    await assertLang(session, lang)
    return audited(ctx, 'dcsn.category.create', `${s.key}/${categoryId}/${collection}/${lang}`.slice(0, 200), async () => {
      // schema-fields.md「第 2 步」：POST /dcsn/category/{categoryId}/{related}?lang=，body {name, slug, order, customFields, parentId?}，回 201 {data:{id}}
      const res = await cmsCall(session, 'POST', `/dcsn/category/${enc(categoryId)}/${enc(collection)}`, {
        query: { lang },
        body: { json: { name, slug, order: order ?? await nextOrder(session, categoryId, collection, lang, parentId), customFields: {}, ...(parentId ? { parentId } : {}) } },
      })
      const id = (res.json as { data?: { id?: unknown } } | null)?.data?.id
      if (typeof id !== 'string' || !id) throw new ToolError('臘腸狗後台回傳的分類節點格式不認得，不確定有沒有建立成功，請用 list_categories 確認。')
      return {
        result: { id, name, slug, categoryId, collection, lang },
        changes: { nodeId: [null, id], name: [null, name], slug: [null, slug] },
      }
    })
  }))
}

/**
 * 不給 order 時排到同一層的最後（Les 決定，2026-12-11）：SIT 實測後台照送出的 order 存、不會自己排，送 1 會跟第一個節點同號插到前面。
 * 讀分類樹（{data:[…]} 巢狀 children，或平的陣列帶 parentId）取同一層最大的 order + 1；讀不到就退回 1。
 */
async function nextOrder(session: Parameters<typeof cmsCall>[0], categoryId: string, collection: string, lang: string, parentId?: string): Promise<number> {
  let tree: unknown
  try {
    tree = (await cmsCall(session, 'GET', `/dcsn/category/${enc(categoryId)}/${enc(collection)}/tree`, { query: { lang } })).json
  } catch {
    return 1
  }
  let max = 0
  const walk = (nodes: unknown, parent: string | null) => {
    if (!Array.isArray(nodes)) return
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue
      const o = n as { id?: unknown, order?: unknown, parentId?: unknown, children?: unknown }
      const p = parent ?? (typeof o.parentId === 'string' ? o.parentId : null)
      if (p === (parentId ?? null) && typeof o.order === 'number' && Number.isFinite(o.order)) max = Math.max(max, o.order)
      if (typeof o.id === 'string') walk(o.children, o.id)
    }
  }
  walk(Array.isArray(tree) ? tree : (tree as { data?: unknown } | null)?.data, null)
  return max + 1
}


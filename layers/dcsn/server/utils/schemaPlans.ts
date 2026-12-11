// schema 計畫：AI 提出 → 提出者本人在 console 核准 → AI 執行（備份 → 重建 meta → POST → 讀回驗證，失敗自動用備份還原）；另有備份還原。
// 形狀與地雷：~/.claude/skills/dcsn-cms-upload/schema-fields.md。POST /dcsn/schema/{type}/{id} 是整份覆蓋，{type} 一律用計畫的 kind，
// 不用 detectShape 的形狀標籤決定。操作紀錄只放 planId、站台、對象、新增數量、backupId，不放 schema 內容。
// Nitro 會自動匯入這裡的匯出（server/utils 頂層），名稱要避開核心與其他 layer 已有的名稱。
import { createError } from 'h3'
import type { AuditInput } from '../../../../server/utils/audit'
import type { ConsoleUser } from '../../../../server/utils/session'
import type {
  SchemaBackupView, SchemaChangeSummary, SchemaPlanAffected, SchemaPlanKind, SchemaPlanStatus, SchemaPlanView, TaxonomyPlanInput,
} from '../../shared/types'
import { withSiteLock } from './content'
import type { DcsnDeps } from './deps'
import { DcsnHttpError } from './http'
import { ToolError, cmsCall, toolError, type McpContext } from './mcp/context'
import { languagesOf } from './mcp/tools/read'
import {
  applyChanges, cloneTaxonomy, rebuildMeta, summarizeChanges, taxonomyMeta, validateAddOnly, type ContentListEntry, type RenameChange, type SchemaChange,
} from './schemaOps'
import { shortCode, stableHash } from './secret'
import { getDcsnSession, type DcsnSession } from './session'
import { assertDcsnAuditReady, siteCredentials, type SiteDoc } from './sites'

export const SCHEMA_PLAN_TTL_MS = 30 * 60_000

// ---- 儲存層 ----

export interface SchemaPlanDoc {
  id: string
  planId: string
  siteId: string
  kind: SchemaPlanKind
  contentId: string
  changes: (SchemaChange | RenameChange)[] | null
  taxonomy: TaxonomyPlanInput | null
  beforeHash: string
  after: unknown
  meta: unknown
  summary: SchemaChangeSummary
  affected: SchemaPlanAffected
  proposer: { sub: string, name: string }
  status: SchemaPlanStatus
  approvedAt: Date | null
  /** 開始執行（approved → executing）的時間；計畫頁用它判斷是不是可能中斷了。舊資料沒有時為 null。 */
  executingAt?: Date | null
  executedAt: Date | null
  backupId: string | null
  error: string | null
  createdAt: Date
  expiresAt: Date
}

export type SchemaPlanInsert = Omit<SchemaPlanDoc, 'id'>
export type SchemaPlanPatch = Partial<Pick<SchemaPlanDoc, 'status' | 'approvedAt' | 'executingAt' | 'executedAt' | 'backupId' | 'error' | 'meta'>>

/** 計畫停在「執行中」超過這段時間，計畫頁才標示「可能中斷」並顯示用備份還原（正常執行只要幾秒到一兩分鐘）。 */
export const PLAN_STALL_MS = 5 * 60_000

/** 計畫儲存層：正式用 mongoose（deps.ts），測試用記憶體（test/dcsn/memRepo.ts）。 */
export interface SchemaPlanRepo {
  /** planId 撞號回 null，呼叫端重新產生。 */
  insert(doc: SchemaPlanInsert): Promise<SchemaPlanDoc | null>
  findByPlanId(planId: string): Promise<SchemaPlanDoc | null>
  /** 條件式更新（原子）：狀態在 from 裡，而且有給 notExpiredAt 時 expiresAt 要晚於它，才更新；不符回 null。 */
  transition(planId: string, from: SchemaPlanStatus[], patch: SchemaPlanPatch, notExpiredAt?: Date): Promise<SchemaPlanDoc | null>
}

export interface SchemaBackupDoc {
  id: string
  siteId: string
  kind: SchemaPlanKind
  contentId: string
  schema: unknown
  meta: unknown
  reason: string
  actor: { sub: string, name: string }
  createdAt: Date
}

export type SchemaBackupInsert = Omit<SchemaBackupDoc, 'id'>
export type SchemaBackupSummary = Omit<SchemaBackupDoc, 'schema' | 'meta'>

export interface SchemaBackupRepo {
  insert(doc: SchemaBackupInsert): Promise<SchemaBackupDoc>
  findById(id: string): Promise<SchemaBackupDoc | null>
  /** 新到舊，不含 schema 與 meta。 */
  listRecent(o: { siteId?: string, limit: number }): Promise<SchemaBackupSummary[]>
}

// ---- 共用 ----

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const enc = encodeURIComponent
const ok2xx = (status: number) => status >= 200 && status < 300
const nowOf = (deps: DcsnDeps) => deps.now?.() ?? new Date()
const schemaPath = (kind: SchemaPlanKind, id: string) => `/dcsn/schema/${kind}/${enc(id)}`
const auditTarget = (siteKey: string, kind: SchemaPlanKind, id: string) => `${siteKey}/schema/${kind}/${id}`.slice(0, 200)
const approveUrlOf = (origin: string, planId: string) => `${origin}/dcsn/plans/${planId}`
const NOT_FOUND = '找不到這個計畫（計畫編號不對，或不是你提出的計畫）。'

const STATUS_LABEL: Record<SchemaPlanStatus, string> = {
  proposed: '等待核准', approved: '已核准', rejected: '已拒絕', executing: '執行中', executed: '已執行', failed: '執行失敗',
}

/** 驗證失敗、還原等結果要原樣回給 AI 的錯誤；changes 會寫進操作紀錄。 */
class PlanFailure extends ToolError {
  constructor(message: string, readonly changes: AuditInput['changes'] = {}) {
    super(message)
    this.name = 'PlanFailure'
  }
}

const errorCodeOf = (e: unknown): string => {
  if (e instanceof PlanFailure) return 'plan_failed'
  if (e instanceof DcsnHttpError) return e.code
  if (e instanceof ToolError) return 'tool_error'
  const m = (e as { statusMessage?: unknown } | null)?.statusMessage
  return typeof m === 'string' && m ? m : 'unknown'
}

/** MCP 端：寫入前先確認操作紀錄可寫；成功或失敗都記一筆。 */
async function auditedTool<T>(
  deps: DcsnDeps, ctx: McpContext, action: AuditInput['action'], target: string,
  run: () => Promise<{ result: T, changes?: AuditInput['changes'] }>,
): Promise<T> {
  try {
    await assertDcsnAuditReady(deps)
  } catch {
    throw new ToolError('操作紀錄暫時無法寫入，為了安全先不執行這個操作，請稍後再試。')
  }
  const common = { actor: ctx.user, module: 'dcsn', ip: ctx.ip, action, target }
  let out: Awaited<ReturnType<typeof run>>
  try {
    out = await run()
  } catch (e) {
    await deps.audit({ ...common, result: 'error', errorCode: errorCodeOf(e), ...(e instanceof PlanFailure ? { changes: e.changes } : {}) })
    throw e
  }
  await deps.audit({ ...common, result: 'ok', ...(out.changes ? { changes: out.changes } : {}) })
  return out.result
}

// ---- getcontentlist 與 meta ----

/** getcontentlist 可能是 {single:[],collection:[],category:[]}，也可能是帶 type 的陣列；兩種都吃。 */
function entriesOf(json: unknown, kind: SchemaPlanKind): Record<string, unknown>[] {
  if (Array.isArray(json)) return json.filter(isObj).filter(v => String(v.type ?? v.section ?? '') === kind)
  if (isObj(json) && Array.isArray(json[kind])) return (json[kind] as unknown[]).filter(isObj)
  return []
}

function findEntry(json: unknown, kind: SchemaPlanKind, id: string): ContentListEntry | null {
  const e = entriesOf(json, kind).find(v => String(v.id ?? '') === id)
  return e ? { ...e, id: String(e.id), name: e.name } : null
}

async function readContentList(session: DcsnSession): Promise<unknown> {
  return (await cmsCall(session, 'GET', '/dcsn/getcontentlist', { query: { type: 'all' } })).json
}

/** 重建 POST 要帶的 meta；getcontentlist 找不到就不寫（meta 錯了會蓋掉後台的頁面名稱，缺 meta 會 500 並污染 schema）。 */
async function rebuildPlanMeta(session: DcsnSession, kind: 'single' | 'collection', id: string): Promise<unknown> {
  const entry = findEntry(await readContentList(session), kind, id)
  if (!entry) throw new ToolError(`getcontentlist 找不到 ${kind}「${id.slice(0, 60)}」，無法重建 meta（meta 錯了會蓋掉後台的頁面名稱），沒有寫入。`)
  // 名稱一律原樣帶回 getcontentlist 的值（single、collection 都一樣）。2026-12-11 SIT 實測：側欄顯示的就是 meta.name
  // （getcontentlist 讀的也是它），而 schema 裡 post_meta.name 是建立時的舊值；以前照技能文件改用 post_meta.name，
  // 結果執行計畫把 esg_test 的側欄名「ESG 測試頁」改成「內容頁」。加欄位不該動到名稱，所以照原值寫回。
  return rebuildMeta(entry)
}

async function defaultLanguage(session: DcsnSession): Promise<string> {
  const { defaultLanguage: d, list } = await languagesOf(session)
  return d || list[0]?.value || ''
}

async function collectionTotal(session: DcsnSession, id: string): Promise<number | null> {
  const lang = await defaultLanguage(session)
  const j = (await cmsCall(session, 'GET', `/dcsn/collection/${enc(id)}`, { query: { page: 1, limit: 1, lang } })).json
  const data = isObj(j) && isObj(j.data) ? j.data : isObj(j) ? j : {}
  const t = data.total ?? data.totalCount
  return typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : null
}

// ---- 提出 ----

async function insertPlan(deps: DcsnDeps, doc: Omit<SchemaPlanInsert, 'planId'>): Promise<SchemaPlanDoc> {
  for (let i = 0; i < 5; i++) {
    const saved = await deps.plans.insert({ ...doc, planId: shortCode(8) })
    if (saved) return saved
  }
  throw new ToolError('產生計畫編號失敗，請再試一次。')
}

function newPlanBase(deps: DcsnDeps, ctx: McpContext) {
  const createdAt = nowOf(deps)
  return {
    proposer: { sub: ctx.user.sub, name: ctx.user.name }, status: 'proposed' as const,
    approvedAt: null, executingAt: null, executedAt: null, backupId: null, error: null,
    createdAt, expiresAt: new Date(createdAt.getTime() + SCHEMA_PLAN_TTL_MS),
  }
}

function proposeResult(ctx: McpContext, plan: SchemaPlanDoc) {
  return {
    result: {
      planId: plan.planId,
      status: plan.status,
      summary: plan.summary,
      affected: plan.affected,
      approveUrl: approveUrlOf(ctx.origin, plan.planId),
      expiresAt: plan.expiresAt.toISOString(),
      message: '計畫已建立，還沒有改任何東西。請把核准連結交給 PM（核准頁只能在公司網路開），30 分鐘內要核准並執行；PM 說已核准之後再呼叫 execute_plan。',
    },
    changes: { planId: [null, plan.planId], addedCount: [null, plan.summary.addedKeys.length] } as AuditInput['changes'],
  }
}

/**
 * 改名稱（rename）：只改 meta.name，schema 本身不動。沒給的語系保留原名稱；語系必須是站台的語系；一個計畫最多一次。
 * 回傳 null 表示這個計畫沒有改名稱。
 */
async function planRename(session: DcsnSession, ops: RenameChange[], currentName: unknown): Promise<{ before: unknown, after: Record<string, string> } | null> {
  if (!ops.length) return null
  if (ops.length > 1) throw new ToolError('一個計畫只能改一次名稱（rename），請合併成一項。')
  const { list } = await languagesOf(session)
  const langs = list.map(l => l.value)
  const bad = Object.keys(ops[0]!.name).filter(k => !langs.includes(k))
  if (bad.length) throw new ToolError(`名稱的語系 ${bad.join('、')} 不在這個站台的語系清單（${langs.join('、')}），沒有建立計畫。`)
  const base: Record<string, string> = {}
  if (isObj(currentName)) for (const [k, v] of Object.entries(currentName)) if (typeof v === 'string') base[k] = v
  const after = { ...base, ...ops[0]!.name }
  return stableHash(after) === stableHash(currentName) ? { before: currentName, after: {} } : { before: currentName, after }
}

const withName = (meta: unknown, name: Record<string, string> | undefined): unknown =>
  name && isObj(meta) ? { ...meta, name } : meta

export async function proposePlan(
  deps: DcsnDeps, ctx: McpContext,
  input: { site: string, kind: 'single' | 'collection', id: string, changes: (SchemaChange | RenameChange)[] },
) {
  const { site, session } = await ctx.sites.resolve(input.site)
  const { kind, id } = input
  const renameOps = input.changes.filter((c): c is RenameChange => c.op === 'rename')
  const schemaChanges = input.changes.filter((c): c is SchemaChange => c.op !== 'rename')
  return auditedTool(deps, ctx, 'dcsn.schema.propose', auditTarget(site.key, kind, id), async () => {
    const before = (await cmsCall(session, 'GET', schemaPath(kind, id))).json
    const applied = applyChanges(before, schemaChanges, { kind })
    if ('errors' in applied) throw new ToolError(`改動不能套用，沒有建立計畫：\n- ${applied.errors.join('\n- ')}`)
    const violations = validateAddOnly(before, applied.after)
    if (violations.length) throw new ToolError(`改動違反「只增不減」，沒有建立計畫：\n- ${violations.join('\n- ')}`)
    const summary: SchemaChangeSummary = summarizeChanges(before, applied.after)
    const originalMeta = await rebuildPlanMeta(session, kind, id)
    const rename = await planRename(session, renameOps, isObj(originalMeta) ? originalMeta.name : undefined)
    if (rename && Object.keys(rename.after).length) summary.rename = rename
    if (!summary.addedKeys.length && !summary.reorders.length && !summary.rename) throw new ToolError('這些改動不會讓 schema 或名稱有任何變化，沒有建立計畫。')
    const meta = withName(originalMeta, summary.rename?.after)
    const affected: SchemaPlanAffected = kind === 'single'
      ? { pages: 1, note: '這一頁' }
      : { pages: await collectionTotal(session, id), note: '這個集合的總筆數（預設語系）' }
    const plan = await insertPlan(deps, {
      ...newPlanBase(deps, ctx), siteId: site.id, kind, contentId: id, changes: input.changes, taxonomy: null,
      beforeHash: stableHash(before), after: applied.after, meta, summary, affected,
    })
    return proposeResult(ctx, plan)
  })
}

export async function proposeTaxonomy(deps: DcsnDeps, ctx: McpContext, input: TaxonomyPlanInput & { site: string }) {
  const { site, session } = await ctx.sites.resolve(input.site)
  const { categoryId, name, related, cloneFrom, maxSelectable, layer } = input
  return auditedTool(deps, ctx, 'dcsn.schema.propose', auditTarget(site.key, 'category', categoryId), async () => {
    const list = await readContentList(session)
    if (findEntry(list, 'category', categoryId)) {
      throw new ToolError(`分類 id「${categoryId}」已經存在。這個流程只能註冊新的 taxonomy，不能覆蓋既有的；請換一個新的 id（例如 <集合 id>_tag）。`)
    }
    const missing = related.filter(r => !findEntry(list, 'collection', r))
    if (missing.length) throw new ToolError(`綁定的集合不存在：${missing.join('、')}。請用 site_overview 確認集合 id。`)
    const source = (await cmsCall(session, 'GET', schemaPath('category', cloneFrom))).json
    let after: unknown
    try {
      after = cloneTaxonomy(source, { categoryId, name, maxSelectable, layer })
    } catch (e) {
      throw new ToolError(`無法複製「${cloneFrom}」的定義：${(e as Error).message}`)
    }
    const taxonomy: TaxonomyPlanInput = { categoryId, name, related: [...related], cloneFrom, maxSelectable, layer }
    const plan = await insertPlan(deps, {
      ...newPlanBase(deps, ctx), siteId: site.id, kind: 'category', contentId: categoryId, changes: null, taxonomy,
      // 新的 taxonomy 原本不存在；執行前改用「getcontentlist 裡還沒有這個 id」判斷有沒有被別人搶先建立
      beforeHash: stableHash(null), after, meta: taxonomyMeta({ categoryId, name, related }),
      summary: { addedKeys: [`category.${categoryId}`], blockFieldCounts: [], reorders: [] },
      affected: { pages: null, note: `新的分類，綁定集合：${related.join('、')}` },
    })
    return proposeResult(ctx, plan)
  })
}

// ---- 查詢（MCP）----

/** 只能查自己提出的計畫；別人的一律回找不到。 */
export async function getOwnPlan(deps: DcsnDeps, ctx: McpContext, planId: string) {
  const plan = await deps.plans.findByPlanId(String(planId))
  if (!plan || plan.proposer.sub !== ctx.user.sub) throw new ToolError(NOT_FOUND)
  const expired = nowOf(deps) >= plan.expiresAt
  return {
    planId: plan.planId, status: plan.status, statusLabel: STATUS_LABEL[plan.status], expired,
    kind: plan.kind, contentId: plan.contentId, summary: plan.summary, affected: plan.affected,
    approveUrl: approveUrlOf(ctx.origin, plan.planId), expiresAt: plan.expiresAt.toISOString(),
    approvedAt: plan.approvedAt?.toISOString() ?? null, executedAt: plan.executedAt?.toISOString() ?? null,
    backupId: plan.backupId, error: plan.error,
  }
}

// ---- 執行 ----

/** 計畫不能執行時丟出原因（終結狀態優先，再看過期，最後是還沒核准）。 */
function assertExecutable(plan: SchemaPlanDoc, now: Date, approveUrl: string): void {
  if (plan.status === 'executed') throw new ToolError('這個計畫已經執行過了，不能再執行一次。')
  if (plan.status === 'executing') throw new ToolError('這個計畫正在執行中，請稍後用 get_plan 查看結果。')
  if (plan.status === 'failed') throw new ToolError(`這個計畫之前執行失敗：${plan.error ?? '（沒有記錄原因）'} 要再改請重新提出。`)
  if (plan.status === 'rejected') throw new ToolError('PM 沒有核准（已拒絕）這個計畫，沒有執行。需要的話請跟 PM 討論後重新提出。')
  if (now >= plan.expiresAt) throw new ToolError('這個計畫已經過期（建立後 30 分鐘內要核准並執行），沒有執行。請重新提出。')
  if (plan.status === 'proposed') throw new ToolError(`這個計畫還沒有核准。請 PM 打開核准連結 ${approveUrl}（只能在公司網路開）按「核准」，PM 說已核准之後再呼叫 execute_plan。`)
}

/** 讀回的 schema 是否「只增不減」而且計畫新增的 key 都在；有問題回說明。 */
function verifyReread(before: unknown, reread: unknown, addedKeys: string[]): string | null {
  const v = validateAddOnly(before, reread)
  if (v.length) return v.slice(0, 3).join('；') + (v.length > 3 ? `（共 ${v.length} 項）` : '')
  let have: string[]
  try {
    have = summarizeChanges(before, reread).addedKeys
  } catch {
    return '讀回的 schema 形狀無法辨識'
  }
  const missing = addedKeys.filter(k => !have.includes(k))
  return missing.length ? `新增的 ${missing.slice(0, 5).join('、')} 不在讀回的 schema 裡` : null
}

/** 用備份整份寫回，再讀回比對雜湊；任何一步失敗都回 false。 */
async function writeBackBackup(session: DcsnSession, kind: SchemaPlanKind, id: string, schema: unknown, meta: unknown): Promise<boolean> {
  try {
    const res = await session.call('POST', schemaPath(kind, id), { body: { json: { schema, meta } } })
    if (!ok2xx(res.status)) return false
    const re = await session.call('GET', schemaPath(kind, id))
    return ok2xx(re.status) && stableHash(re.json) === stableHash(schema)
  } catch {
    return false
  }
}

/** POST 一次、讀回、驗證；回傳問題說明（沒問題回 null）。 */
async function postAndVerify(session: DcsnSession, plan: SchemaPlanDoc, meta: unknown, verify: (reread: unknown) => string | null | Promise<string | null>): Promise<string | null> {
  try {
    const res = await session.call('POST', schemaPath(plan.kind, plan.contentId), { body: { json: { schema: plan.after, meta } } })
    if (!ok2xx(res.status)) return `寫入時後台回 HTTP ${res.status}`
    const re = await session.call('GET', schemaPath(plan.kind, plan.contentId))
    if (!ok2xx(re.status)) return `寫入後讀回失敗（HTTP ${re.status}）`
    return await verify(re.json)
  } catch (e) {
    return e instanceof DcsnHttpError ? `寫入過程連線失敗（${e.code}）` : '寫入過程發生錯誤'
  }
}

interface ExecuteOutcome {
  result: { planId: string, status: 'executed', backupId: string | null, addedKeys: string[], message: string }
  changes?: AuditInput['changes']
}

async function executeSchema(deps: DcsnDeps, ctx: McpContext, plan: SchemaPlanDoc, session: DcsnSession): Promise<ExecuteOutcome> {
  const kind = plan.kind as 'single' | 'collection'
  const id = plan.contentId
  const base = { planId: [null, plan.planId] } as AuditInput['changes']
  const backToApproved = () => deps.plans.transition(plan.planId, ['executing'], { status: 'approved' })

  // 1. 重新讀 schema，跟提出時比對；同時重建 meta、存備份。這些步驟失敗時什麼都還沒寫，計畫回到 approved 可以再試。
  let current: unknown
  let meta: unknown
  let backup: SchemaBackupDoc
  try {
    current = (await cmsCall(session, 'GET', schemaPath(kind, id))).json
    if (stableHash(current) !== plan.beforeHash) {
      const msg = '提出計畫之後 schema 已被改過（可能有人在後台改了），為了不蓋掉別人的改動，沒有執行。請重新提出。'
      await deps.plans.transition(plan.planId, ['executing'], { status: 'failed', error: msg })
      throw new PlanFailure(msg, base)
    }
    meta = await rebuildPlanMeta(session, kind, id)
    backup = await deps.backups.insert({
      siteId: plan.siteId, kind, contentId: id, schema: current, meta, reason: `plan:${plan.planId}`,
      actor: { sub: ctx.user.sub, name: ctx.user.name }, createdAt: nowOf(deps),
    })
    // 備份一存好就寫回計畫：之後 POST、讀回驗證、自動還原途中如果程序中斷，計畫頁仍看得到備份、可以用它還原
    await deps.plans.transition(plan.planId, ['executing'], { backupId: backup.id })
  } catch (e) {
    if (!(e instanceof PlanFailure)) await backToApproved()
    throw e
  }

  // 2. POST 完整 wrapper，讀回驗證。meta 照 getcontentlist 原值，有改名稱時換成核准的新名稱，並確認 getcontentlist 讀回一致。
  const newName = plan.summary.rename?.after
  const sendMeta = withName(meta, newName)
  const changes = {
    ...base, backupId: [null, backup.id], addedCount: [null, plan.summary.addedKeys.length],
    ...(newName ? { renamed: [null, true] } : {}),
  } as AuditInput['changes']
  const problem = await postAndVerify(session, plan, sendMeta, async (reread) => {
    const v = verifyReread(current, reread, plan.summary.addedKeys)
    if (v || !newName) return v
    const entry = findEntry(await readContentList(session), kind, id)
    return entry && stableHash(entry.name) === stableHash(newName) ? null : '讀回的頁面名稱跟送出的不同'
  })
  if (!problem) {
    await deps.plans.transition(plan.planId, ['executing'], { status: 'executed', executedAt: nowOf(deps), backupId: backup.id, meta: sendMeta, error: null })
    return {
      result: {
        planId: plan.planId, status: 'executed', backupId: backup.id, addedKeys: plan.summary.addedKeys,
        message: `已執行，schema 已更新並驗證通過。執行前的 schema 存成備份 ${backup.id}，有問題時 PM 可以到 console 還原。`,
      },
      changes,
    }
  }

  // 3. 驗證失敗：用備份還原，還原也要驗證；絕不宣稱成功。
  const restored = await writeBackBackup(session, kind, id, backup.schema, meta)
  const error = restored
    ? `寫入後驗證失敗（${problem}），已用備份 ${backup.id} 還原成執行前的 schema，後台沒有被改動。`
    : `寫入後驗證失敗（${problem}），而且自動還原也失敗了，schema 可能是壞的。請立刻請 PM 到 console 用備份 ${backup.id} 還原，或請工程師處理。`
  await deps.plans.transition(plan.planId, ['executing'], { status: 'failed', error, backupId: backup.id, meta })
  throw new PlanFailure(error, { ...changes, rolledBack: [null, restored] })
}

async function executeTaxonomy(deps: DcsnDeps, plan: SchemaPlanDoc, session: DcsnSession): Promise<ExecuteOutcome> {
  const id = plan.contentId
  const base = { planId: [null, plan.planId] } as AuditInput['changes']
  let list: unknown
  try {
    list = await readContentList(session)
  } catch (e) {
    await deps.plans.transition(plan.planId, ['executing'], { status: 'approved' })
    throw e
  }
  if (findEntry(list, 'category', id)) {
    const msg = `提出計畫之後，分類 id「${id}」已經被建立了。這個流程不能覆蓋既有的 taxonomy，沒有執行。請重新提出（換一個新的 id）。`
    await deps.plans.transition(plan.planId, ['executing'], { status: 'failed', error: msg })
    throw new PlanFailure(msg, base)
  }
  const related = plan.taxonomy?.related ?? []
  const problem = await postAndVerify(session, plan, plan.meta, async (reread) => {
    if (stableHash(reread) !== stableHash(plan.after)) return '讀回的定義跟送出的不同'
    const entry = findEntry(await readContentList(session), 'category', id)
    if (!entry) return 'getcontentlist 沒有出現這個分類'
    const got = Array.isArray(entry.related) ? entry.related.map(String) : []
    return related.every(r => got.includes(r)) ? null : '分類沒有綁定到指定的集合'
  })
  if (!problem) {
    await deps.plans.transition(plan.planId, ['executing'], { status: 'executed', executedAt: nowOf(deps), error: null })
    return {
      result: { planId: plan.planId, status: 'executed', backupId: null, addedKeys: plan.summary.addedKeys, message: `已註冊分類「${id}」。接著可以用 create_category_node 建立分類節點。` },
      changes: base,
    }
  }
  // 新的 taxonomy 沒有「原本的樣子」可以還原；正式站禁用 schema DELETE，所以只回報、交給人處理。
  const error = `註冊分類「${id}」後驗證失敗（${problem}）。這個流程不會自動刪除 taxonomy（正式站禁用刪除 schema），請工程師到後台確認。`
  await deps.plans.transition(plan.planId, ['executing'], { status: 'failed', error })
  throw new PlanFailure(error, base)
}

export async function executePlan(deps: DcsnDeps, ctx: McpContext, planId: string) {
  const plan = await deps.plans.findByPlanId(String(planId))
  if (!plan || plan.proposer.sub !== ctx.user.sub) throw new ToolError(NOT_FOUND)
  const approveUrl = approveUrlOf(ctx.origin, plan.planId)
  assertExecutable(plan, nowOf(deps), approveUrl)
  const siteDoc = await deps.repo.findById(plan.siteId)
  if (!siteDoc) throw new ToolError('這個計畫的站台已經不存在，沒有執行。')
  const { session } = await ctx.sites.resolve(siteDoc.key)
  return auditedTool(deps, ctx, 'dcsn.schema.execute', auditTarget(siteDoc.key, plan.kind, plan.contentId), () =>
    // 同一站的執行、還原、collection 新增依序進行；approved → executing 用條件式更新，同一個計畫最多執行一次
    withSiteLock(plan.siteId, async () => {
      const claimed = await deps.plans.transition(plan.planId, ['approved'], { status: 'executing', executingAt: nowOf(deps) }, nowOf(deps))
      if (!claimed) {
        assertExecutable(await deps.plans.findByPlanId(plan.planId) ?? plan, nowOf(deps), approveUrl)
        throw new ToolError('這個計畫目前不能執行，請用 get_plan 查看狀態。')
      }
      return claimed.kind === 'category' ? executeTaxonomy(deps, claimed, session) : executeSchema(deps, ctx, claimed, session)
    }))
}

// ---- console：核准、拒絕、檢視 ----

const httpError = (statusCode: number, statusMessage: string, message: string) => createError({ statusCode, statusMessage, message })

async function planOr404(deps: DcsnDeps, planId: string): Promise<SchemaPlanDoc> {
  const plan = await deps.plans.findByPlanId(String(planId))
  if (!plan) throw httpError(404, 'not_found', '找不到這個計畫')
  return plan
}

function toPlanView(plan: SchemaPlanDoc, site: SiteDoc | null, user: Pick<ConsoleUser, 'sub'>, now: Date): SchemaPlanView {
  const isProposer = plan.proposer.sub === user.sub
  const expired = now >= plan.expiresAt
  const blockedReason = !isProposer
    ? `只有提出這個計畫的人（${plan.proposer.name || '提出者'}）可以核准或拒絕`
    : plan.status !== 'proposed'
      ? `這個計畫目前是「${STATUS_LABEL[plan.status]}」，不能核准`
      : expired ? '計畫已經過期（建立後 30 分鐘內有效），請 AI 重新提出' : null
  return {
    planId: plan.planId,
    site: site ? { id: site.id, key: site.key, name: site.name, env: site.env } : null,
    kind: plan.kind, contentId: plan.contentId, status: plan.status,
    summary: plan.summary, affected: plan.affected, taxonomy: plan.taxonomy,
    proposer: { name: plan.proposer.name },
    isProposer,
    canApprove: blockedReason === null,
    canReject: isProposer && (plan.status === 'proposed' || plan.status === 'approved'),
    blockedReason,
    createdAt: plan.createdAt.toISOString(), expiresAt: plan.expiresAt.toISOString(),
    approvedAt: plan.approvedAt?.toISOString() ?? null, executedAt: plan.executedAt?.toISOString() ?? null,
    backupId: plan.backupId, error: plan.error,
    // 執行超過 PLAN_STALL_MS 還停在 executing：可能中斷（舊資料沒有 executingAt 也算）
    possiblyInterrupted: plan.status === 'executing' && (!plan.executingAt || now.getTime() - plan.executingAt.getTime() >= PLAN_STALL_MS),
  }
}

export async function getPlanView(deps: DcsnDeps, user: Pick<ConsoleUser, 'sub'>, planId: string): Promise<SchemaPlanView> {
  const plan = await planOr404(deps, planId)
  return toPlanView(plan, await deps.repo.findById(plan.siteId), user, nowOf(deps))
}

async function decide(deps: DcsnDeps, user: Pick<ConsoleUser, 'sub' | 'name'>, planId: string, approve: boolean): Promise<SchemaPlanView> {
  const plan = await planOr404(deps, planId)
  const verb = approve ? '核准' : '拒絕'
  if (plan.proposer.sub !== user.sub) throw httpError(403, 'forbidden', `只有提出這個計畫的人可以${verb}`)
  const now = nowOf(deps)
  const from: SchemaPlanStatus[] = approve ? ['proposed'] : ['proposed', 'approved']
  if (!from.includes(plan.status)) throw httpError(409, 'conflict', `這個計畫目前是「${STATUS_LABEL[plan.status]}」，不能${verb}`)
  if (approve && now >= plan.expiresAt) throw httpError(409, 'expired', '計畫已經過期（建立後 30 分鐘內有效），請 AI 重新提出')
  await assertDcsnAuditReady(deps)
  const updated = await deps.plans.transition(plan.planId, from, approve ? { status: 'approved', approvedAt: now } : { status: 'rejected' }, approve ? now : undefined)
  if (!updated) throw httpError(409, 'conflict', `計畫狀態剛剛變了，不能${verb}，請重新整理`)
  const site = await deps.repo.findById(plan.siteId)
  await deps.audit({
    actor: { sub: user.sub, name: user.name }, module: 'dcsn', ip: deps.ip,
    action: approve ? 'dcsn.schema.approve' : 'dcsn.schema.reject',
    target: auditTarget(site?.key ?? plan.siteId, plan.kind, plan.contentId),
    result: 'ok', changes: { planId: [null, plan.planId], status: [plan.status, updated.status] },
  })
  return toPlanView(updated, site, user, now)
}

export const approvePlan = (deps: DcsnDeps, user: Pick<ConsoleUser, 'sub' | 'name'>, planId: string) => decide(deps, user, planId, true)
export const rejectPlan = (deps: DcsnDeps, user: Pick<ConsoleUser, 'sub' | 'name'>, planId: string) => decide(deps, user, planId, false)

// ---- console：備份清單與還原 ----

export async function listSchemaBackups(deps: DcsnDeps, q: { siteId?: string }): Promise<SchemaBackupView[]> {
  const rows = await deps.backups.listRecent({ ...(q.siteId ? { siteId: q.siteId } : {}), limit: 200 })
  const sites = new Map((await deps.repo.list()).map(s => [s.id, s]))
  return rows.map(r => ({
    id: r.id, siteId: r.siteId, siteKey: sites.get(r.siteId)?.key ?? '', siteName: sites.get(r.siteId)?.name ?? '',
    kind: r.kind, contentId: r.contentId, reason: r.reason, actorName: r.actor.name, createdAt: r.createdAt.toISOString(),
  }))
}

/** 臘腸狗後台的錯誤轉成 console 的 502（訊息沿用 MCP 的中文說明，不帶帳密或回應內容）。 */
function toHttp(e: unknown): unknown {
  if ((e as { statusCode?: unknown } | null)?.statusCode !== undefined) return e
  return httpError(502, 'bad_gateway', toolError(e).content.map(c => (c.type === 'text' ? c.text : '')).join(''))
}

/**
 * 用備份還原：先把現況備份一次（reason restore；現況讀不到，例如 schema 已被壞 POST 污染，就跳過這一步），
 * 再用備份內容和重建的 meta POST，讀回雜湊必須和備份相同，不同就回報錯誤（不再自動還原）。
 * 站台不必打開：還原是 console 上的人工救援，不經過 AI。
 */
export async function restoreBackup(deps: DcsnDeps, user: Pick<ConsoleUser, 'sub' | 'name'>, backupId: string) {
  const backup = await deps.backups.findById(String(backupId))
  if (!backup) throw httpError(404, 'not_found', '找不到這份備份')
  if (backup.kind === 'category') throw httpError(400, 'bad_request', '分類定義的備份不能從這裡還原')
  const site = await deps.repo.findById(backup.siteId)
  if (!site) throw httpError(404, 'not_found', '這份備份的站台已經不存在')
  await assertDcsnAuditReady(deps)
  const kind = backup.kind
  const common = {
    actor: { sub: user.sub, name: user.name }, module: 'dcsn', ip: deps.ip,
    action: 'dcsn.schema.restore' as const, target: auditTarget(site.key, kind, backup.contentId),
  }
  const changes: NonNullable<AuditInput['changes']> = { backupId: [null, backup.id] }
  try {
    const out = await withSiteLock(site.id, async () => {
      const session = getDcsnSession(siteCredentials(site), deps.key)
      const path = schemaPath(kind, backup.contentId)
      const cur = await session.call('GET', path)
      let currentBackupId: string | null = null
      if (ok2xx(cur.status)) {
        currentBackupId = (await deps.backups.insert({
          siteId: site.id, kind, contentId: backup.contentId, schema: cur.json, meta: null, reason: 'restore',
          actor: { sub: user.sub, name: user.name }, createdAt: nowOf(deps),
        })).id
        changes.currentBackupId = [null, currentBackupId]
      }
      const meta = await rebuildPlanMeta(session, kind, backup.contentId)
      const res = await session.call('POST', path, { body: { json: { schema: backup.schema, meta } } })
      if (!ok2xx(res.status)) throw httpError(502, 'restore_failed', `還原寫入失敗（臘腸狗後台回 HTTP ${res.status}），請工程師檢查。`)
      const re = await session.call('GET', path)
      if (!ok2xx(re.status) || stableHash(re.json) !== stableHash(backup.schema)) {
        throw httpError(502, 'restore_mismatch', '還原後讀回的 schema 跟備份不同，請工程師檢查（沒有再自動還原）。')
      }
      return { restored: true as const, backupId: backup.id, currentBackupId }
    })
    await deps.audit({ ...common, result: 'ok', changes })
    return out
  } catch (e) {
    await deps.audit({ ...common, result: 'error', errorCode: errorCodeOf(e), changes })
    throw toHttp(e)
  }
}

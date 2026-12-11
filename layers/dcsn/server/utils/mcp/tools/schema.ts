// schema 計畫工具：propose_schema_change、propose_taxonomy、get_plan、execute_plan。
// 只能「提出」改動；PM 在 console 核准後才能執行。邏輯在 server/utils/schemaPlans.ts。
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { executePlan, getOwnPlan, proposePlan, proposeTaxonomy } from '../../schemaPlans'
import type { RenameChange, SchemaChange } from '../../schemaOps'
import { runTool, type McpContext } from '../context'

const SITE = z.string().min(1).describe('站台代號（key），由 list_sites 取得')
const PLAN_ID = z.string().min(1).max(20).describe('計畫編號（提出時回傳的 planId）')
const KEY = z.string().min(1).max(100)
const LOC = z.enum(['article', 'aside'])
const FIELD = z.object({
  key: KEY.describe('欄位 key，不可含空白，不能跟同一區塊既有的 key 重複'),
  type: z.string().min(1).describe('欄位型別，照 get_schema 裡既有欄位的寫法（例如 text、editor、media）'),
  label: z.string().min(1).describe('後台顯示的欄位名稱'),
}).catchall(z.unknown()).describe('新欄位；其他屬性（helper、placeholder 等）照 get_schema 既有欄位的寫法可以一起給')
const CHANGE = z.discriminatedUnion('op', [
  z.object({ op: z.literal('addField'), location: LOC, blockKey: KEY.describe('要加欄位的既有區塊 key'), field: FIELD }),
  z.object({
    op: z.literal('addBlock'),
    location: LOC,
    block: z.object({
      key: KEY.describe('新區塊 key，同一頁不能重複'),
      title: z.string().optional().describe('區塊標題（single 形狀用）'),
      label: z.unknown().optional().describe('區塊名稱，可以是字串或 {語系: 名稱}'),
      fields: z.array(FIELD).describe('新區塊的欄位'),
    }),
  }),
  z.object({
    op: z.literal('reorder'),
    location: z.enum(['article', 'aside', 'blocks']),
    blockKey: KEY.optional().describe('給了就是重排這個區塊裡的欄位；不給就是重排這一層的區塊'),
    order: z.array(z.string()).describe('新的順序，必須剛好是現有 key 的一個排列（不能少也不能多）'),
  }),
  z.object({
    op: z.literal('rename'),
    name: z.record(z.string().min(1).max(20), z.string().trim().min(1).max(100))
      .describe('新的頁面名稱 {語系: 名稱}，語系必須是 site_overview 列出的值；沒給的語系保留原名稱'),
  }),
])

const FLOW = '提出後還沒有改任何東西：把回傳的核准連結（approveUrl）交給 PM，並告訴 PM 核准頁只能在公司網路開；計畫建立後 30 分鐘內要核准並執行。PM 說已核准之後，才呼叫 execute_plan。'

export function registerSchemaTools(server: McpServer, ctx: McpContext): void {
  server.registerTool('propose_schema_change', {
    title: '提出 schema 改動',
    description: `提出某個單頁（single）或集合（collection）的欄位結構改動，建立一個待核准的計畫。只能新增欄位（addField）、新增區塊（addBlock）、同一層重排（reorder），以及改這個單頁或集合在後台側欄的頁面名稱（rename，一個計畫最多一次）；不能刪除欄位或區塊、改欄位 key、改型別或改 validation，違反就直接拒絕。先用 get_schema 讀過現有結構再提。回傳計畫編號、改動摘要（新增的 key、各區塊欄位數前後、重排前後）、受影響的頁面數與核准連結。${FLOW}`,
    inputSchema: {
      site: SITE,
      kind: z.enum(['single', 'collection']).describe('single 單頁或 collection 集合（決定寫入哪一種 schema，務必確認）'),
      id: z.string().min(1).describe('內容類型 id，由 site_overview 取得'),
      changes: z.array(CHANGE).min(1).max(50).describe('改動清單，依序套用'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, ({ site, kind, id, changes }) => runTool(() => proposePlan(ctx.deps, ctx, { site, kind, id, changes: changes as (SchemaChange | RenameChange)[] })))

  server.registerTool('propose_taxonomy', {
    title: '提出新的分類（taxonomy）',
    description: `提出註冊一個新的分類或標籤維度（taxonomy），綁定到指定的集合，建立一個待核准的計畫。定義是複製一個既有的分類（cloneFrom，分類常用既有的 *_category、標籤常用 *_tag），只改 id、名稱、可選數量與層級。categoryId 已經存在就拒絕（不能覆蓋既有的 taxonomy，也不要改共用標籤的綁定，請新建專屬的）。註冊完成後才能用 create_category_node 建節點。${FLOW}`,
    inputSchema: {
      site: SITE,
      categoryId: z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/, '只能用英數字、底線與連字號').describe('新的分類 id，例如 support_tag'),
      name: z.union([z.string().min(1), z.record(z.string(), z.string())]).describe('顯示名稱，建議用 {語系: 名稱}，例如 {"zh-TW":"支援標籤","en_US":"Support tag"}'),
      related: z.array(z.string().min(1)).min(1).max(20).describe('要綁定的集合 id'),
      cloneFrom: z.string().min(1).describe('要複製定義的既有分類 id（site_overview 的 category 清單）'),
      maxSelectable: z.number().int().min(0).describe('可選幾個；0 是不限（標籤常用），分類常用 1'),
      layer: z.number().int().min(1).max(10).describe('層級，通常是 1'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, input => runTool(() => proposeTaxonomy(ctx.deps, ctx, input)))

  server.registerTool('get_plan', {
    title: '查看計畫',
    description: '查看自己提出的 schema 計畫：狀態（等待核准、已核准、已拒絕、執行中、已執行、執行失敗）、摘要、到期時間、核准連結、失敗原因與備份編號。只能查自己提出的計畫。',
    inputSchema: { planId: PLAN_ID },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, ({ planId }) => runTool(() => getOwnPlan(ctx.deps, ctx, planId)))

  server.registerTool('execute_plan', {
    title: '執行已核准的計畫',
    description: '執行 PM 已經在 console 核准的 schema 計畫。只有 PM 明確說已核准之後才呼叫，不要自己猜。只能執行自己提出、已核准、還沒過期（建立後 30 分鐘內）的計畫；提出之後 schema 被別人改過會拒絕，要重新提出。console 會先備份現有 schema，寫入後讀回驗證，驗證失敗會自動用備份還原並回報。這會直接改動正式的欄位結構。',
    inputSchema: { planId: PLAN_ID },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  }, ({ planId }) => runTool(() => executePlan(ctx.deps, ctx, planId)))
}

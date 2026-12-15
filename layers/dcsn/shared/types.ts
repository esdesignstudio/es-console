// 臘腸狗 MCP 模組：伺服器與畫面共用的資料形狀。
export type DcsnEnv = 'test' | 'prod'

/** 站台對外的樣子：不含密碼與密文。日期一律 ISO 字串。 */
export interface SiteView {
  id: string
  key: string
  name: string
  env: DcsnEnv
  backendUrl: string
  username: string
  open: boolean
  /** AI 能不能寫入：測試站常開；正式站要在打開期間。讀取不受影響。 */
  writable: boolean
  enabledUntil: string | null
  createdBy: { sub: string, name: string }
  updatedAt: string
}

export interface SiteCreateInput {
  key: string
  name: string
  env: DcsnEnv
  backendUrl: string
  username: string
  password: string
}

export type SitePatchInput = Partial<Omit<SiteCreateInput, 'key'>>

/** 同意頁要顯示的授權請求（不含 code_challenge）。 */
export interface ConsentRequestView {
  clientName: string
  name: string
  expiresAt: string
  /** 授權完成後會回到的網域（redirect_uri 的 hostname）。 */
  redirectHost: string
  /** 允許後會被取代（自動中斷）的舊連線數：同一人、同一個回呼網址。 */
  replaceCount: number
}

/** 「連線」頁一列：同一次同意（grantId）。 */
export interface ConnectionView {
  grantId: string
  clientName: string
  createdAt: string
  lastUsedAt: string | null
  /** 整條連線的絕對到期日（授權後 90 天，refresh 不延長）；舊資料沒記時為 null。 */
  expiresAt: string | null
}

/** 「連線 › 所有人」分頁（admin）的一列：多了使用者。 */
export interface AdminConnectionView extends ConnectionView {
  sub: string
  userName: string
}

/** 上傳區的一個檔案：6 碼代碼給 AI 引用。日期是 ISO 字串。 */
export interface DropView {
  code: string
  filename: string
  contentType: string
  size: number
  createdAt: string
  expiresAt: string
  /** 已經用這個檔案上傳過的站台代號。 */
  uploadedTo: string[]
}

export type SchemaPlanKind = 'single' | 'collection' | 'category'
/** executing：執行中（核准 → 執行的轉換用條件式更新，避免同一個計畫被執行兩次）。 */
export type SchemaPlanStatus = 'proposed' | 'approved' | 'rejected' | 'executing' | 'executed' | 'failed'

/** schema 改動摘要（同 schemaOps 的 ChangeSummary）。addedKeys 格式：`article.hero`（區塊）、`article.hero.subtitle`（欄位）。 */
export interface SchemaChangeSummary {
  addedKeys: string[]
  blockFieldCounts: { location: string, blockKey: string, before: number, after: number }[]
  reorders: { location: string, blockKey?: string, before: string[], after: string[] }[]
  /** 改名稱（側欄與內容清單顯示的頁面名稱，即 schema meta.name）：前後的 {語系: 名稱}。 */
  rename?: { before: unknown, after: Record<string, string> }
}

/** 受影響的頁面：single 是這一頁（1）；collection 是集合總筆數（後台沒給時 null）；新 taxonomy 為 null。 */
export interface SchemaPlanAffected { pages: number | null, note: string }

export interface TaxonomyPlanInput {
  categoryId: string
  name: unknown
  related: string[]
  cloneFrom: string
  maxSelectable: number
  layer: number
}

/** 核准頁要顯示的計畫（不含 schema 本體）。日期是 ISO 字串。 */
export interface SchemaPlanView {
  planId: string
  site: { id: string, key: string, name: string, env: DcsnEnv } | null
  kind: SchemaPlanKind
  contentId: string
  status: SchemaPlanStatus
  summary: SchemaChangeSummary
  affected: SchemaPlanAffected
  taxonomy: TaxonomyPlanInput | null
  proposer: { name: string }
  isProposer: boolean
  canApprove: boolean
  canReject: boolean
  /** 不能核准的原因；可以核准時為 null。 */
  blockedReason: string | null
  createdAt: string
  expiresAt: string
  approvedAt: string | null
  executedAt: string | null
  backupId: string | null
  error: string | null
  /** 停在「執行中」超過 5 分鐘（PLAN_STALL_MS）：執行可能中斷，計畫頁顯示說明與用備份還原。 */
  possiblyInterrupted: boolean
}

/** schema 備份清單的一列（不含 schema 本體）。 */
export interface SchemaBackupView {
  id: string
  siteId: string
  siteKey: string
  siteName: string
  kind: SchemaPlanKind
  contentId: string
  reason: string
  actorName: string
  createdAt: string
}

/** 內容快照清單的一列（不含內容全文）。 */
export interface SnapshotListItem {
  id: string
  siteId: string
  siteKey: string
  siteName: string
  kind: 'single' | 'collection'
  contentId: string
  itemId: string
  lang: string
  action: 'write' | 'publish' | 'create'
  actorName: string
  createdAt: string
  restored: boolean
  restoredAt: string | null
  restoredByName: string
  afterVersion: number | null
}

export interface SnapshotListPage {
  page: number
  pageSize: number
  hasMore: boolean
  items: SnapshotListItem[]
}

/** 還原前的差異：目前的內容（有草稿看草稿）與快照要還原的內容。 */
export interface SnapshotRestoreDiff {
  current: unknown
  snapshot: unknown
}

export type SnapshotRestoreResult = { status: 'restored' } | { status: 'needs_confirm', diff: SnapshotRestoreDiff }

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
}

/** 「我的連線」一列：同一次同意（grantId）。 */
export interface ConnectionView {
  grantId: string
  clientName: string
  createdAt: string
  lastUsedAt: string | null
}

/** 上傳區的一個檔案：6 碼代碼給 AI 引用。日期是 ISO 字串。 */
export interface DropView {
  code: string
  filename: string
  contentType: string
  size: number
  expiresAt: string
}

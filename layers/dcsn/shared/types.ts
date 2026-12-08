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

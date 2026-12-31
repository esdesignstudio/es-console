export const MONITOR_CATEGORIES = ['project', 'customer', 'internal', 'other'] as const
export type MonitorCategory = typeof MONITOR_CATEGORIES[number]
export type MonitorStatus = 'up' | 'warning' | 'down'
export type CheckErrorCode = 'TIMEOUT' | 'DNS_FAIL' | 'CONN_REFUSED' | 'TLS_INVALID' | 'BLOCKED_URL' | 'NETWORK_ERROR'

export const CATEGORY_LABELS: Record<MonitorCategory, string> = { project: '專案', customer: '客戶', internal: '自家網站', other: '其他' }
export const ERROR_LABELS: Record<CheckErrorCode, string> = {
  TIMEOUT: '連線逾時',
  DNS_FAIL: 'DNS 失敗',
  CONN_REFUSED: '連線被拒',
  TLS_INVALID: '憑證無效',
  BLOCKED_URL: '指向內網位址',
  NETWORK_ERROR: '網路錯誤',
}

export interface CheckResult {
  status: MonitorStatus
  /** 0 = 沒拿到 HTTP 回應 */
  httpStatus: number
  responseMs: number
  redirectCount: number
  finalUrl: string
  tlsIssuer?: string
  tlsExpiresAt?: Date
  tlsDaysUntilExpiry?: number
  server?: string
  title?: string
  error?: CheckErrorCode
}

export interface HistoryPoint { t: string; s: MonitorStatus; code?: number; ms?: number; tls?: number; err?: string }
export type LatestCheck = Omit<CheckResult, 'tlsExpiresAt'> & { checkedAt: string; tlsExpiresAt?: string }
export interface NamedRef { id: string; name: string }

/** 新增、修改監控項目送出的內容。 */
export interface MonitorSiteInput {
  name: string
  url: string
  enabled: boolean
  category: MonitorCategory
  projectId: string | null
  customerId: string | null
  notes: string
}

export interface MonitorSiteView extends MonitorSiteInput {
  id: string
  /** 名稱來自 Studio Core；讀不到或已刪除時是 null。 */
  project: NamedRef | null
  customer: NamedRef | null
  latest: LatestCheck | null
  history24h: HistoryPoint[]
}

export interface MonitorSitesResponse { sites: MonitorSiteView[]; studioCoreUrl: string }

/** Studio Core 的客戶與專案名稱。 */
export interface MonitorDirectoryData {
  customers: NamedRef[]
  projects: (NamedRef & { customerId: string | null })[]
}
/** fresh=false：這次沒讀到，回的是上次的名稱。 */
export interface MonitorDirectoryResponse extends MonitorDirectoryData { fresh: boolean }

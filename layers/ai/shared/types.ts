// es-ai 管理 API 的資料形狀（照 es-ai-service internal/admin/admin.go）。伺服器與畫面共用。
export interface AiSite {
  site_id: string
  name: string
  customer_id: string
  status: 'active' | 'suspended'
  quota_usd: number
  period_start: string | null
  period_end: string | null
  anthropic_key_last4: string
  has_token: boolean
  /** 本計費月已用（quota_usd 是每月額度，台北每月 1 號重新計算） */
  used_usd: number
  /** 本計費月的起點與結束（不含）；不在合約期間內為 null */
  month_start: string | null
  month_end: string | null
  created_at: string
}

export interface AiSitePatch {
  status?: 'active' | 'suspended'
  quota_usd?: number
  period_start?: string
  period_end?: string
  name?: string
  customer_id?: string
}

export interface AiUsageMonth {
  month: string
  calls: number
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_write_tokens: number
  cost_usd: number
  /** 依功能拆分，費用高到低（舊版 es-ai 沒有這個欄位） */
  kinds?: AiUsageKind[]
}

export interface AiUsageKind {
  kind: string
  calls: number
  cost_usd: number
}

// GET /admin/v1/pricing（訂價參考）
export interface AiPricingKind {
  kind: string
  calls: number
  cost_usd: number
  avg_usd: number
  p90_usd: number
}

export interface AiPricingSite {
  site_id: string
  name: string
  quota_usd: number
  months: { month: string, cost_usd: number, contract: boolean }[]
  cost_usd: number
  /** 合約期間內月份的平均每月費用 */
  avg_month_usd: number
}

export interface AiPricing {
  from: string
  to: string
  months: string[]
  kinds: AiPricingKind[]
  sites: AiPricingSite[]
}

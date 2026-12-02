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
  used_usd: number
  created_at: string
}

export interface AiSitePatch {
  status?: 'active' | 'suspended'
  quota_usd?: number
  period_start?: string | null
  period_end?: string | null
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
}

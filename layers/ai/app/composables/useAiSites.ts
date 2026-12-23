import type { AiPricing, AiSite, AiSitePatch, AiUsageMonth } from '../../shared/types'

// AI 站台管理的 API 呼叫（打 console 自己的 /api/ai/*）。
export function useAiSites() {
  const api = useApi()
  const base = '/api/ai/sites'
  const enc = (id: string) => encodeURIComponent(id)
  return {
    list: () => api<AiSite[]>(base),
    get: (id: string) => api<AiSite>(`${base}/${enc(id)}`),
    create: (body: { site_id: string, name: string, customer_id: string }) => api<AiSite>(base, { method: 'POST', body }),
    update: (id: string, body: AiSitePatch) => api<AiSite>(`${base}/${enc(id)}`, { method: 'PATCH', body }),
    setKey: (id: string, key: string) => api<{ anthropic_key_last4: string }>(`${base}/${enc(id)}/anthropic-key`, { method: 'PUT', body: { key } }),
    rotateToken: (id: string) => api<{ token: string }>(`${base}/${enc(id)}/token`, { method: 'POST' }),
    usage: (id: string, from: string, to: string) => api<{ months: AiUsageMonth[] }>(`${base}/${enc(id)}/usage`, { query: { from, to } }),
    pricing: (from: string, to: string) => api<AiPricing>('/api/ai/pricing', { query: { from, to } }),
  }
}

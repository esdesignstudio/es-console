import type { SiteCreateInput, SitePatchInput, SiteView } from '../../shared/types'

// 臘腸狗站台管理的 API 呼叫（打 console 自己的 /api/dcsn/*）。
export function useDcsn() {
  const api = useApi()
  const base = '/api/dcsn/sites'
  const enc = (id: string) => encodeURIComponent(id)
  return {
    listSites: () => api<SiteView[]>(base),
    getSite: (id: string) => api<SiteView>(`${base}/${enc(id)}`),
    createSite: (body: SiteCreateInput) => api<SiteView>(base, { method: 'POST', body }),
    updateSite: (id: string, body: SitePatchInput) => api<SiteView>(`${base}/${enc(id)}`, { method: 'PATCH', body }),
    openSite: (id: string, hours: 1 | 4 | 8) => api<SiteView>(`${base}/${enc(id)}/open`, { method: 'POST', body: { hours } }),
    closeSite: (id: string) => api<SiteView>(`${base}/${enc(id)}/close`, { method: 'POST' }),
  }
}

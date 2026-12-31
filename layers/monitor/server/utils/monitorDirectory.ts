// 客戶與專案名稱：以 Studio Core 為準，讀 GET /api/sso/directory（沿用 SSO 的 client 憑證）。
import type { MonitorCategory, MonitorDirectoryData, NamedRef } from '../../shared/types'
import { providerUrl, ssoReady, type SsoClientConfig } from '../../../../server/utils/ssoClient'

export const PROVIDER_DIRECTORY_PATH = '/api/sso/directory'
const TIMEOUT_MS = 10_000

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** 格式不對就回 null（呼叫端沿用上次的名稱），不要用壞資料蓋掉好的。 */
export function parseDirectory(raw: unknown): MonitorDirectoryData | null {
  const { customers, projects } = (raw ?? {}) as Record<string, unknown>
  if (!Array.isArray(customers) || !Array.isArray(projects)) return null
  const named = (x: any): NamedRef | null => (str(x?.id) && str(x?.name) ? { id: x.id, name: x.name } : null)
  return {
    customers: customers.map(named).filter(x => x !== null),
    projects: projects.flatMap((p: any) => {
      const n = named(p)
      return n ? [{ ...n, customerId: str(p.customerId) || null }] : []
    }),
  }
}

export async function fetchDirectory(config: SsoClientConfig, fetchImpl: typeof fetch = fetch): Promise<MonitorDirectoryData> {
  if (!ssoReady(config)) throw new Error('SSO 未設定')
  const basic = Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`).toString('base64')
  const res = await fetchImpl(providerUrl(config, PROVIDER_DIRECTORY_PATH), {
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { accept: 'application/json', authorization: `Basic ${basic}` },
  })
  if (!res.ok) throw new Error(`回應 ${res.status}`)
  const data = parseDirectory(await res.json())
  if (!data) throw new Error('格式不正確')
  return data
}

/** 項目自己的客戶優先，沒有才用專案的客戶。 */
export function resolveNames(site: { projectId?: string | null; customerId?: string | null; category?: MonitorCategory }, dir: MonitorDirectoryData | null): { project: NamedRef | null; customer: NamedRef | null } {
  const p = site.projectId ? dir?.projects.find(x => x.id === site.projectId) : undefined
  const find = (id?: string | null) => (id ? dir?.customers.find(x => x.id === id) : undefined)
  const c = find(site.customerId) ?? find(p?.customerId)
  return { project: p ? { id: p.id, name: p.name } : null, customer: c ? { id: c.id, name: c.name } : null }
}

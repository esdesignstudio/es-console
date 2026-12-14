import type { OpenHours } from '../utils/dcsnTime'
import type { AdminConnectionView, ConnectionView, ConsentRequestView, DropView, SchemaBackupView, SchemaPlanView, SiteCreateInput, SitePatchInput, SiteView, SnapshotListItem, SnapshotListPage, SnapshotRestoreResult } from '../../shared/types'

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
    openSite: (id: string, hours: OpenHours) => api<SiteView>(`${base}/${enc(id)}/open`, { method: 'POST', body: { hours } }),
    getConsentRequest: (id: string) => api<ConsentRequestView>(`/api/dcsn/oauth/request/${enc(id)}`),
    consent: (req: string, approve: boolean) => api<{ redirectTo: string }>('/api/dcsn/oauth/consent', { method: 'POST', body: { req, approve } }),
    listConnections: () => api<ConnectionView[]>('/api/dcsn/connections'),
    revokeConnection: (grantId: string) => api<{ ok: true }>(`/api/dcsn/connections/${enc(grantId)}`, { method: 'DELETE' }),
    listAllConnections: () => api<AdminConnectionView[]>('/api/dcsn/admin/connections'),
    adminRevokeConnection: (grantId: string) => api<{ ok: true }>(`/api/dcsn/admin/connections/${enc(grantId)}`, { method: 'DELETE' }),
    listDrops: () => api<DropView[]>('/api/dcsn/drops'),
    uploadDrops: (files: File[]) => {
      const body = new FormData()
      for (const f of files) body.append('files', f, f.name)
      return api<Pick<DropView, 'code' | 'filename' | 'expiresAt'>[]>('/api/dcsn/drops', { method: 'POST', body })
    },
    closeSite: (id: string) => api<SiteView>(`${base}/${enc(id)}/close`, { method: 'POST' }),
    getPlan: (planId: string) => api<SchemaPlanView>(`/api/dcsn/plans/${enc(planId)}`),
    approvePlan: (planId: string) => api<SchemaPlanView>(`/api/dcsn/plans/${enc(planId)}/approve`, { method: 'POST' }),
    rejectPlan: (planId: string) => api<SchemaPlanView>(`/api/dcsn/plans/${enc(planId)}/reject`, { method: 'POST' }),
    listSnapshots: (page: number) => api<SnapshotListPage>('/api/dcsn/snapshots', { query: { page } }),
    getSnapshot: (id: string) => api<SnapshotListItem & { before: unknown }>(`/api/dcsn/snapshots/${enc(id)}`),
    restoreSnapshot: (id: string, body: { publish: boolean, confirmChanged?: boolean }) =>
      api<SnapshotRestoreResult>(`/api/dcsn/snapshots/${enc(id)}/restore`, { method: 'POST', body }),
    listSchemaBackups: () => api<SchemaBackupView[]>('/api/dcsn/schema-backups'),
    restoreSchemaBackup: (backupId: string) => api<{ restored: true, backupId: string, currentBackupId: string | null }>(`/api/dcsn/schema-backups/${enc(backupId)}/restore`, { method: 'POST' }),
  }
}

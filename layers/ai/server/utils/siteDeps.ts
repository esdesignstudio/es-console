// 路由共用：組出 SiteDeps（Nitro 自動匯入）。
import type { H3Event } from 'h3'
import type { ConsoleUser } from '../../../../server/utils/session'
import type { SiteDeps } from './siteService'

export function siteDepsOf(event: H3Event, user: ConsoleUser): SiteDeps {
  return { admin: useAiAdmin(), audit: recordAudit, ensureAuditStore, actor: { sub: user.sub, name: user.name }, ip: requestIp(event) }
}

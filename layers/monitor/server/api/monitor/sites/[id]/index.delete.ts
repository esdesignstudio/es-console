import { recordAudit, requestIp } from '../../../../../../../server/utils/audit'
import { HealthCheckLog } from '../../../../models/HealthCheckLog'
import { findSite } from '../../../../utils/monitorStore'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const site = await findSite(getRouterParam(event, 'id'))
  await site.deleteOne()
  await HealthCheckLog.deleteMany({ siteId: site._id })
  await recordAudit({
    actor: { sub: user.sub, name: user.name },
    module: 'monitor',
    action: 'monitor.site.delete',
    target: site.name,
    changes: { url: [site.url, null] },
    result: 'ok',
    ip: requestIp(event),
  })
  return { ok: true }
})

import { connectDb } from '../../../../../../server/utils/db'
import { recordAudit, requestIp } from '../../../../../../server/utils/audit'
import { MonitoredSite } from '../../../models/MonitoredSite'
import { parseMonitorSite, rejectPrivateUrl } from '../../../utils/monitorInput'
import { checkInBackground } from '../../../utils/monitorStore'

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const input = parseMonitorSite(await readBody(event))
  await rejectPrivateUrl(input.url)
  await connectDb()
  const site = await MonitoredSite.create({ ...input, createdBy: user.sub })
  const id = String(site._id)
  await recordAudit({
    actor: { sub: user.sub, name: user.name },
    module: 'monitor',
    action: 'monitor.site.create',
    target: input.name,
    changes: { url: [null, input.url], category: [null, input.category], enabled: [null, input.enabled] },
    result: 'ok',
    ip: requestIp(event),
  })
  if (input.enabled) checkInBackground({ id, url: input.url })
  return { id }
})

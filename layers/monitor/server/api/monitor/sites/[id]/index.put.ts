import { diffChanges, recordAudit, requestIp } from '../../../../../../../server/utils/audit'
import { parseMonitorSite, rejectPrivateUrl } from '../../../../utils/monitorInput'
import { checkInBackground, findSite } from '../../../../utils/monitorStore'

const FIELDS = ['name', 'url', 'enabled', 'category', 'projectId', 'customerId', 'notes']

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const site = await findSite(getRouterParam(event, 'id'))
  const input = parseMonitorSite(await readBody(event))
  const urlChanged = input.url !== site.url
  if (urlChanged) await rejectPrivateUrl(input.url)
  const changes = diffChanges(site.toObject(), { ...input }, FIELDS)
  site.set(input)
  await site.save()
  await recordAudit({
    actor: { sub: user.sub, name: user.name },
    module: 'monitor',
    action: 'monitor.site.update',
    target: input.name,
    changes,
    result: 'ok',
    ip: requestIp(event),
  })
  const id = String(site._id)
  if (urlChanged && input.enabled) checkInBackground({ id, url: input.url })
  return { id }
})

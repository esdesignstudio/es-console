import { normalizeIssuer } from '../../../../../../server/utils/ssoClient'
import type { MonitorSitesResponse } from '../../../../shared/types'
import { siteViews } from '../../../utils/monitorStore'

export default defineEventHandler(async (event): Promise<MonitorSitesResponse> => {
  await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return { sites: await siteViews(), studioCoreUrl: normalizeIssuer(useRuntimeConfig(event).ssoIssuer) }
})

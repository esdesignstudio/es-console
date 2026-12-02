// 緊接在登入檢查之後：寫入型 API 驗 Origin（見 utils/originGuard.ts）。
import { getRequestHeader, getRequestHost, getRequestProtocol } from 'h3'
import { isOriginAllowed, parseOrigin } from '../utils/originGuard'

export default defineEventHandler((event) => {
  const expectedOrigin = parseOrigin(useRuntimeConfig(event).publicOrigin)
    ?? `${getRequestProtocol(event)}://${getRequestHost(event)}`
  const ok = isOriginAllowed({
    method: event.method,
    path: event.path,
    origin: getRequestHeader(event, 'origin'),
    secFetchSite: getRequestHeader(event, 'sec-fetch-site'),
    expectedOrigin,
  })
  if (ok) return
  setResponseStatus(event, 403)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return { error: 'forbidden_origin' }
})

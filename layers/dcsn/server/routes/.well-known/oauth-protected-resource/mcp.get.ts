import { oauthGate } from '../../../utils/oauth/gate'
import { publicOriginOf, resourceMetadata } from '../../../utils/oauth/metadata'

// RFC 9728 的路徑形式（資源是 /mcp 時用戶端會找這條），內容與根路徑相同。
export default defineEventHandler((event) => {
  const off = oauthGate(event, 'text')
  if (off) return off
  setResponseHeader(event, 'Cache-Control', 'public, max-age=300')
  return resourceMetadata(publicOriginOf(event))
})

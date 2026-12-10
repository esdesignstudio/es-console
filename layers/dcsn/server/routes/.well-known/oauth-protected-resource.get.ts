import { oauthGate } from '../../utils/oauth/gate'
import { publicOriginOf, resourceMetadata } from '../../utils/oauth/metadata'

// 公開的探索文件，不需登入。
export default defineEventHandler((event) => {
  const off = oauthGate(event, 'text')
  if (off) return off
  setResponseHeader(event, 'Cache-Control', 'public, max-age=300')
  return resourceMetadata(publicOriginOf(event))
})

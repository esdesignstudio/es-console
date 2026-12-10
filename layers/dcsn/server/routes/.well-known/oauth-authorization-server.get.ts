import { oauthGate } from '../../utils/oauth/gate'
import { authServerMetadata, publicOriginOf } from '../../utils/oauth/metadata'

export default defineEventHandler((event) => {
  const off = oauthGate(event, 'text')
  if (off) return off
  setResponseHeader(event, 'Cache-Control', 'public, max-age=300')
  return authServerMetadata(publicOriginOf(event))
})

import { authServerMetadata, publicOriginOf } from '../../utils/oauth/metadata'

export default defineEventHandler((event) => {
  setResponseHeader(event, 'Cache-Control', 'public, max-age=300')
  return authServerMetadata(publicOriginOf(event))
})

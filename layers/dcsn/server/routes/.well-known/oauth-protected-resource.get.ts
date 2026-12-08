import { publicOriginOf, resourceMetadata } from '../../utils/oauth/metadata'

// 公開的探索文件，不需登入。
export default defineEventHandler((event) => {
  setResponseHeader(event, 'Cache-Control', 'public, max-age=300')
  return resourceMetadata(publicOriginOf(event))
})

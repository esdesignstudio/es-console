// 遠端 MCP 端點：POST /mcp（Streamable HTTP、無狀態、直接回 JSON）。
// 順序：總開關 → Bearer 驗證 → 方法檢查。
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { dcsnDepsOf, mongoOauthRepo } from '../utils/deps'
import { buildMcpContext } from '../utils/mcp/context'
import { buildMcpServer } from '../utils/mcp/server'
import { bearerChallenge, verifyBearer } from '../utils/oauth/bearer'
import { oauthGate } from '../utils/oauth/gate'
import { publicOriginOf } from '../utils/oauth/metadata'

export default defineEventHandler(async (event) => {
  const off = oauthGate(event, 'json')
  if (off) return off

  const identity = await verifyBearer(mongoOauthRepo(), getRequestHeader(event, 'authorization'), new Date())
  if (!identity) {
    setResponseStatus(event, 401)
    setResponseHeader(event, 'WWW-Authenticate', bearerChallenge(publicOriginOf(event)))
    setResponseHeader(event, 'Cache-Control', 'no-store')
    return { error: 'unauthorized' }
  }

  if (event.method !== 'POST') {
    setResponseStatus(event, 405)
    setResponseHeader(event, 'Allow', 'POST')
    return { error: 'method_not_allowed' }
  }

  const user = { sub: identity.sub, name: identity.name }
  const server = buildMcpServer(buildMcpContext(dcsnDepsOf(event, { ...user, loginAt: Date.now() }), user, { origin: publicOriginOf(event) }))
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  event.node.res.on('close', () => {
    void transport.close()
    void server.close()
  })
  await server.connect(transport)
  await transport.handleRequest(event.node.req, event.node.res, await readBody(event))
})

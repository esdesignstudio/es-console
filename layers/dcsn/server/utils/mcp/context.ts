// MCP 工具共用：呼叫情境（誰在用、哪些站台）、工具錯誤與轉換、對臘腸狗後端的呼叫包裝。
// 錯誤訊息與 log 一律不帶帳密、token、內容全文；只用錯誤碼。
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { SiteView } from '../../../shared/types'
import type { DcsnDeps } from '../deps'
import { DcsnHttpError, type DcsnResponse } from '../http'
import { DcsnAuthError, getDcsnSession, type DcsnSession } from '../session'
import { canWrite } from '../enabled'
import { siteCredentials, toSiteView } from '../sites'

export interface McpContext {
  user: { sub: string, name: string }
  ip: string
  /** console 對外的 origin（組 schema 計畫的核准連結用）。 */
  origin: string
  sites: {
    list(): Promise<SiteView[]>
    /** 站台不存在就丟 ToolError；mode 是 write（預設）時，正式站沒打開也丟 ToolError。讀取不用打開。 */
    resolve(key: string, mode?: 'read' | 'write'): Promise<{ site: SiteView, session: DcsnSession }>
  }
  deps: DcsnDeps
}

/** 要原樣（中文）回給 AI 的錯誤；其他錯誤一律轉成通用訊息。 */
export class ToolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolError'
  }
}

const text = (s: string): string => (s.length > 60 ? `${s.slice(0, 60)}…` : s)

export function buildMcpContext(
  deps: DcsnDeps,
  user: { sub: string, name: string },
  opts: { now?: () => Date, origin?: string } = {},
): McpContext {
  const now = opts.now ?? (() => new Date())
  return {
    user: { sub: user.sub, name: user.name },
    ip: deps.ip,
    origin: opts.origin ?? '',
    deps,
    sites: {
      async list() {
        const at = now()
        return (await deps.repo.list()).map(s => toSiteView(s, at))
      },
      async resolve(key, mode = 'write') {
        const doc = await deps.repo.findByKey(String(key))
        if (!doc) throw new ToolError(`找不到站台「${text(String(key))}」。請先呼叫 list_sites 確認站台代號。`)
        if (mode === 'write' && !canWrite(doc, now())) {
          // 被擋下的寫入也留紀錄（2026-12-15 Les 決定），事後查得到誰試過寫沒打開的正式站；紀錄寫不進去不影響擋下
          try {
            await deps.audit({ actor: { sub: user.sub, name: user.name }, module: 'dcsn', ip: deps.ip, action: 'dcsn.site.write_blocked', target: doc.key, result: 'error', errorCode: 'site_closed' })
          } catch { /* 紀錄失敗照樣擋 */ }
          throw new ToolError(`正式站「${doc.name}」目前沒有打開，只能讀取、不能寫入。請 PM 到 console 的「臘腸狗 MCP › 站台」打開（console 只能在公司網路開，一次最長 7 天）。`)
        }
        return { site: toSiteView(doc, now()), session: getDcsnSession(siteCredentials(doc), deps.key) }
      },
    },
  }
}

const HTTP_MESSAGES: Record<DcsnHttpError['code'], string> = {
  REDIRECT: '臘腸狗後台回應了轉址，已拒絕跟隨。請確認站台設定的後端網址。',
  TOO_LARGE: '臘腸狗後台的回應太大，無法讀取。請縮小範圍（例如分頁）再試。',
  TIMEOUT: '臘腸狗後台逾時沒有回應，請稍後再試。',
  BLOCKED_URL: '站台的後端網址不是公開網址，已被擋下。請到 console 檢查站台設定。',
  NETWORK: '連不上臘腸狗後台，請稍後再試。',
}

export function toolError(e: unknown): CallToolResult {
  const out = (message: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text: message }] })
  if (e instanceof ToolError) return out(e.message)
  if (e instanceof DcsnAuthError && e.code === 'TWO_FACTOR_REQUIRED') return out('臘腸狗後台開了兩步驟驗證，專用帳號無法登入，已暫停 30 分鐘，請聯絡 ES 處理')
  if (e instanceof DcsnAuthError) return out('專用帳號登入失敗，已暫停 30 分鐘，請到 console 檢查站台設定')
  if (e instanceof DcsnHttpError) return out(HTTP_MESSAGES[e.code])
  if (e instanceof Error && e.message === 'BAD_PATH') return out('代號含有不允許的字元，請確認後再試。')
  const code = (e as { code?: unknown } | null)?.code
  console.error('[dcsn-mcp] tool error', typeof code === 'string' ? code : (e as Error | null)?.name ?? 'unknown')
  return out('發生錯誤，請稍後再試')
}

/** 把結果包成工具回傳（JSON 文字）。 */
export function toolOk(data: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] }
}

/** 工具的共同外殼：成功回 JSON，失敗轉成 isError。 */
export async function runTool(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return toolOk(await fn())
  } catch (e) {
    return toolError(e)
  }
}

/** 非 2xx 的回應轉成 ToolError（只帶狀態與簡短錯誤碼，不帶回應內容）。 */
export function assertCmsOk(res: DcsnResponse): void {
  if (res.status >= 200 && res.status < 300) return
  const code = (res.json as { error?: unknown } | null)?.error
  const short = typeof code === 'string' && /^[\w.\-]{1,60}$/.test(code) ? `（${code}）` : ''
  if (res.status === 404) throw new ToolError(`臘腸狗後台找不到這個項目${short}，請確認代號、語系是否正確。`)
  if (res.status === 403) throw new ToolError(`專用帳號沒有這項操作的權限${short}。`)
  if (res.status === 409) throw new ToolError(`內容已被更新（版本衝突）${short}，請重新讀取後再試。`)
  if (res.status >= 500) throw new ToolError(`臘腸狗後台發生錯誤（HTTP ${res.status}）${short}，請稍後再試。`)
  throw new ToolError(`臘腸狗後台拒絕了這個請求（HTTP ${res.status}）${short}。`)
}

/**
 * 對臘腸狗後端的呼叫：非 2xx 轉成 ToolError。
 * allow 列出呼叫端要自己處理的狀態碼（例如寫入時的 409、400），這些狀態直接回傳不丟錯。
 */
export async function cmsCall(
  session: DcsnSession,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  opts: Parameters<DcsnSession['call']>[2] = {},
  allow: readonly number[] = [],
): Promise<DcsnResponse> {
  const res = await session.call(method, path, opts)
  if (!allow.includes(res.status)) assertCmsOk(res)
  return res
}

// 工具模組的登入者：沿用 console 的 session（StudioCore SSO）。
// 形狀對齊 studio-core 的 verifyTokenAndGetUser（user._id / displayName / username），讓搬來的 API 少改。
// console 沒有角色資料（SSO 刻意不傳 role），所以沒有「管理員可刪別人的擷取」這種判斷。
import type { H3Event } from 'h3'
import { requireConsoleUser } from '../../../../server/utils/session'

export interface ToolsUser { _id: string; displayName: string; username: string }

export async function requireToolsUser(event: H3Event): Promise<{ user: ToolsUser }> {
  const u = await requireConsoleUser(event)
  return { user: { _id: u.sub, displayName: u.name, username: u.name } }
}

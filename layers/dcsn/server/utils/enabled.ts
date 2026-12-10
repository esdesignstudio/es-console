import { isEnabledFlag } from '../../../tools/shared/figma-capture/enabled'

/** 站台「打開」可選的小時數與預設值。 */
export const OPEN_HOURS = [1, 4, 8] as const
export const DEFAULT_OPEN_HOURS = 4

/** 臘腸狗 MCP 總開關（runtimeConfig.dcsnMcpEnabled）；判斷規則同網頁轉 Figma 的總開關。 */
export function isMcpEnabled(config: Record<string, unknown>): boolean {
  return isEnabledFlag(config.dcsnMcpEnabled)
}

/** 站台目前是否在打開期間；時間到自動視為關閉。 */
export function isSiteOpen(site: { enabledUntil: Date | null }, now: Date = new Date()): boolean {
  return site.enabledUntil !== null && site.enabledUntil.getTime() > now.getTime()
}

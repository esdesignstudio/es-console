import { isEnabledFlag } from '../../../tools/shared/figma-capture/enabled'

/** 站台「打開」可選的小時數與預設值（2026-12-14 Les 決定加 1 天、7 天，預設 7 天：打開一次撐一週）。 */
export const OPEN_HOURS = [1, 4, 8, 24, 168] as const
export type OpenHours = typeof OPEN_HOURS[number]
export const DEFAULT_OPEN_HOURS: OpenHours = 168

/** 臘腸狗 MCP 總開關（runtimeConfig.dcsnMcpEnabled）；判斷規則同網頁轉 Figma 的總開關。 */
export function isMcpEnabled(config: Record<string, unknown>): boolean {
  return isEnabledFlag(config.dcsnMcpEnabled)
}

/** 站台目前是否在打開期間；時間到自動視為關閉。 */
export function isSiteOpen(site: { enabledUntil: Date | null }, now: Date = new Date()): boolean {
  return site.enabledUntil !== null && site.enabledUntil.getTime() > now.getTime()
}

/**
 * AI 能不能寫入這個站台（2026-12-14 Les 決定）：測試站常開；正式站要在 console 打開期間。
 * 讀取不受這個限制（見 mcp/context.ts 的 resolve(key, 'read')）。
 */
export function canWrite(site: { env: string, enabledUntil: Date | null }, now: Date = new Date()): boolean {
  return site.env === 'test' || isSiteOpen(site, now)
}

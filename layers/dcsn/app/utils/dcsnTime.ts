// 開著到幾點：台北時間，同一天只顯示時間，否則帶月日。
export function untilText(iso: string | null, now: Date = new Date()): string {
  if (!iso) return ''
  const d = new Date(iso)
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, ...o }).format(d)
  const day = (x: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(x)
  const time = fmt({ hour: '2-digit', minute: '2-digit' })
  return day(d) === day(now) ? time : `${fmt({ month: '2-digit', day: '2-digit' })} ${time}`
}

export const HOUR_OPTIONS = [
  { label: '1 小時', value: 1 },
  { label: '4 小時', value: 4 },
  { label: '8 小時', value: 8 },
  { label: '1 天', value: 24 },
  { label: '7 天', value: 168 },
] as const

export type OpenHours = typeof HOUR_OPTIONS[number]['value']
export const DEFAULT_HOURS: OpenHours = 168
export const hoursLabel = (h: OpenHours): string => HOUR_OPTIONS.find(o => o.value === h)?.label ?? `${h} 小時`

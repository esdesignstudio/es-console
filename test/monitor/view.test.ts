import { describe, expect, it } from 'vitest'
import { CELLS, countStatuses, durationText, incidentsOf, latestError, reasonOf, relativeTime, sortSites, subtitleOf, uptimeCells, uptimeSummary } from '~~/layers/monitor/app/utils/monitorView'
import type { HistoryPoint, LatestCheck, MonitorStatus } from '~~/layers/monitor/shared/types'

const NOW = Date.parse('2026-12-31T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const p = (min: number, s: MonitorStatus, o: Partial<HistoryPoint> = {}): HistoryPoint => ({ t: ago(min), s, ...o })

it('reasonOf', () => {
  expect(reasonOf(p(0, 'up'))).toBe('正常')
  expect(reasonOf(p(0, 'down', { err: 'BLOCKED_URL', ms: 9000 }))).toBe('指向內網位址')
  expect(reasonOf(p(0, 'down', { code: 502 }))).toBe('HTTP 502')
  expect(reasonOf(p(0, 'warning', { code: 200, tls: 12, ms: 4000 }))).toBe('TLS 剩 12 天、回應 4000ms（慢）')
  expect(reasonOf(p(0, 'warning', { code: 200, tls: 60, ms: 100 }))).toBe('轉址過多')
})

describe('uptimeCells', () => {
  it('96 格，同一格取最壞的，超過 24 小時的不算', () => {
    const cells = uptimeCells([p(60 * 25, 'down'), p(14, 'down', { err: 'TIMEOUT' }), p(5, 'up'), p(20, 'up')], NOW)
    expect(cells).toHaveLength(CELLS)
    expect(cells.filter(c => c.s !== 'none').map(c => c.s)).toEqual(['up', 'down'])
    expect(cells.at(-1)!.tip).toContain('連線逾時')
  })
  it('主機時鐘稍快：剛檢查的那筆仍在最後一格', () => expect(uptimeCells([p(-1, 'up')], NOW).at(-1)!.s).toBe('up'))
})
it('uptimeSummary', () => {
  expect(uptimeSummary([])).toBe('過去 24 小時無資料')
  expect(uptimeSummary([p(2, 'up'), p(1, 'down')])).toBe('過去 24 小時：1/2 次正常（50.0%）')
})

it('incidentsOf：連續同原因合併、恢復後分開、最新在前', () => {
  const out = incidentsOf([
    p(300, 'down', { err: 'TIMEOUT' }), p(240, 'down', { err: 'TIMEOUT' }), p(180, 'up'), p(120, 'down', { err: 'TIMEOUT' }),
    p(60, 'warning', { tls: 12 }), p(0, 'warning', { tls: 11 }),
  ])
  expect(out.map(i => [i.status, i.reason, i.count, i.minutes])).toEqual([['warning', 'TLS 剩 11 天', 2, 60], ['down', '連線逾時', 1, 0], ['down', '連線逾時', 2, 60]])
})

it('時間文字', () => {
  expect([0, 5, 60, 1440 * 2].map(m => relativeTime(ago(m), NOW))).toEqual(['剛剛', '5 分鐘前', '1 小時前', '2 天前'])
  expect([5, 60, 95].map(durationText)).toEqual(['5 分', '1 時', '1 時 35 分'])
})

const latest = (status: MonitorStatus, o: Partial<LatestCheck> = {}): LatestCheck => ({ status, checkedAt: ago(1), httpStatus: 200, responseMs: 1, redirectCount: 0, finalUrl: '', ...o })
it('latestError', () => {
  expect(latestError(latest('up'))).toBe('')
  expect(latestError(latest('down', { httpStatus: 503 }))).toBe('HTTP 503')
  expect(latestError(latest('down', { httpStatus: 0, error: 'DNS_FAIL' }))).toBe('DNS 失敗')
})
it('subtitleOf：沒有名稱退回分類', () => {
  const s = { category: 'project' as const, customer: { id: 'c', name: '客戶' }, project: { id: 'p', name: '專案' } }
  expect([subtitleOf(s), subtitleOf(s, true), subtitleOf({ ...s, customer: null })]).toEqual(['客戶', '客戶 · 專案', '專案'])
})
it('排序與統計', () => {
  const s = (name: string, st?: MonitorStatus) => ({ name, customer: null, latest: st ? latest(st) : null })
  const list = [s('u'), s('b', 'up'), s('w', 'warning'), s('a', 'up'), s('d', 'down')]
  expect(sortSites(list).map(x => x.name)).toEqual(['d', 'w', 'a', 'b', 'u'])
  expect(countStatuses(list)).toEqual({ up: 2, warning: 1, down: 1, unknown: 1 })
})

import { describe, expect, it, vi } from 'vitest'
import { buildUsageCsv, monthRangeToQuery, parseMonthRange, usageCsvFilename } from '../layers/ai/server/utils/usageCsv'

const u = { month: '2026-12', calls: 40, input_tokens: 1, output_tokens: 2, cache_read_tokens: 3, cache_write_tokens: 4, cost_usd: 23.0040546 }

describe('buildUsageCsv', () => {
  it('BOM、表頭、CRLF', () => {
    const csv = buildUsageCsv([{ month: '2026-12', site: { site_id: 'sit', name: 'SIT', customer_id: 'es' }, usage: u }])
    expect(csv.startsWith('\ufeff月份,站台ID,站台名稱,客戶ID,呼叫次數,輸入token,輸出token,快取讀token,快取寫token,成本USD\r\n')).toBe(true)
    expect(csv).toContain('2026-12,sit,SIT,es,40,1,2,3,4,23.004055')
  })
  it('跳脫逗號、雙引號、換行', () => {
    const csv = buildUsageCsv([{ month: '2026-12', site: { site_id: 'a', name: '京站, "測試"\n二', customer_id: 'x' }, usage: u }])
    expect(csv).toContain('"京站, ""測試""\n二"')
  })
})

describe('CSV 公式注入', () => {
  it('文字欄位以 = + - @ Tab CR 開頭會補單引號，數字與月份不動', () => {
    for (const bad of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx']) {
      const csv = buildUsageCsv([{ month: '2026-12', site: { site_id: 'a', name: bad, customer_id: bad }, usage: { ...u, cost_usd: -1 } }])
      expect(csv).toContain(`'${bad}`)
    }
    const csv = buildUsageCsv([{ month: '2026-12', site: { site_id: '=a', name: 'N', customer_id: 'c' }, usage: { ...u, cost_usd: 0 } }])
    expect(csv).toContain("2026-12,'=a,N,c,40,1,2,3,4,0.000000")
  })
})

describe('parseMonthRange', () => {
  it('預設台北本月', () => {
    expect(parseMonthRange(undefined, undefined, new Date('2026-11-30T16:30:00Z'))).toEqual({ from: '2026-12', to: '2026-12' })
  })
  it('起始晚於結束 → 丟錯', () => {
    expect(() => parseMonthRange('2026-12', '2026-11')).toThrow()
  })
  it('格式錯 → 丟錯', () => {
    expect(() => parseMonthRange('2026-1', '2026-12')).toThrow()
    expect(() => parseMonthRange('2026-13', '2026-13')).toThrow()
    expect(() => parseMonthRange(['2026-12'], '2026-12')).toThrow()
  })
})

it('月份轉成 es-ai 的日期區間', () => {
  expect(monthRangeToQuery({ from: '2026-11', to: '2026-12' })).toEqual({ from: '2026-11-01', to: '2027-01-01' })
  expect(monthRangeToQuery({ from: '2026-12', to: '2026-12' })).toEqual({ from: '2026-12-01', to: '2027-01-01' })
})

it('檔名', () => {
  expect(usageCsvFilename('2026-11', '2026-12')).toBe('es-ai-usage-202611-202612.csv')
})

describe('exportUsageCsv', () => {
  const sites = [
    { site_id: 'b-site', name: 'B', customer_id: 'c' },
    { site_id: 'a-site', name: 'A', customer_id: 'c' },
  ]
  const mk = (fail = false) => {
    const audits: any[] = []
    const calls: any[] = []
    return {
      audits, calls,
      d: {
        admin: async (path: string, init: any) => {
          calls.push([path, init?.query])
          if (fail) throw Object.assign(new Error('x'), { statusMessage: 'unreachable' })
          if (path === '/sites') return sites
          return { months: path.includes('a-site') ? [{ ...u, month: '2026-12' }, { ...u, month: '2026-11' }] : [] }
        },
        audit: async (i: any) => { audits.push(i) },
        ensureAuditStore: async () => {},
        actor: { sub: 's', name: 'n' }, ip: '1.1.1.1',
      } as any,
    }
  }
  it('依站台、月份排序，沒用量不出列，全部時 target 為 *', async () => {
    const { exportUsageCsv } = await import('../layers/ai/server/utils/usageCsv')
    const m = mk()
    const r = await exportUsageCsv(m.d, { from: '2026-11', to: '2026-12', sites: undefined })
    const lines = r.csv.trim().split('\r\n')
    expect(lines).toHaveLength(3)
    expect(lines[1]).toContain('2026-11,a-site')
    expect(lines[2]).toContain('2026-12,a-site')
    expect(m.calls[1][1]).toEqual({ from: '2026-11-01', to: '2027-01-01' })
    expect(m.audits[0]).toMatchObject({ action: 'usage.export', target: '*', result: 'ok', changes: { range: [null, '2026-11~2026-12'] } })
    expect(r.filename).toBe('es-ai-usage-202611-202612.csv')
  })
  it('sites 篩選、未知站台忽略、陣列拒絕', async () => {
    const { exportUsageCsv } = await import('../layers/ai/server/utils/usageCsv')
    const m = mk()
    await exportUsageCsv(m.d, { from: '2026-12', to: '2026-12', sites: 'b-site,nope-site' })
    expect(m.calls.map(c => c[0])).toEqual(['/sites', '/sites/b-site/usage'])
    expect(m.audits[0].target).toBe('b-site,nope-site')
    await expect(exportUsageCsv(m.d, { from: undefined, to: undefined, sites: ['a-site'] })).rejects.toThrow()
    await expect(exportUsageCsv(m.d, { from: undefined, to: undefined, sites: 'Bad_ID' })).rejects.toThrow()
  })
  it('es-ai 失敗記 error 並重新丟出', async () => {
    const { exportUsageCsv } = await import('../layers/ai/server/utils/usageCsv')
    const m = mk(true)
    await expect(exportUsageCsv(m.d, { from: '2026-12', to: '2026-12', sites: undefined })).rejects.toThrow()
    expect(m.audits[0]).toMatchObject({ result: 'error', errorCode: 'unreachable', target: '*' })
  })
})

describe('exportUsageCsv：操作紀錄不可用', () => {
  it('503 且不呼叫 es-ai、不記紀錄', async () => {
    const { exportUsageCsv } = await import('../layers/ai/server/utils/usageCsv')
    const admin = vi.fn(); const audit = vi.fn()
    const d: any = { admin, audit, ensureAuditStore: async () => { throw new Error('down') }, actor: { sub: 's', name: 'n' }, ip: '' }
    await expect(exportUsageCsv(d, { from: undefined, to: undefined, sites: undefined })).rejects.toMatchObject({ statusCode: 503, statusMessage: 'audit_unavailable' })
    expect(admin).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })
})

import { describe, expect, it, vi } from 'vitest'
import { fetchDirectory, parseDirectory, resolveNames } from '~~/layers/monitor/server/utils/monitorDirectory'
import { buildMessage, parseWebhook, sendDiscord, type MonitorNotice } from '~~/layers/monitor/server/utils/monitorDiscord'
import { parseMonitorSite, rejectPrivateUrl } from '~~/layers/monitor/server/utils/monitorInput'
import { runScheduledChecks, transitionOf, type RunDeps } from '~~/layers/monitor/server/utils/monitorRun'
import type { CheckResult, MonitorStatus } from '~~/layers/monitor/shared/types'

const result = (status: MonitorStatus): CheckResult => ({ status, httpStatus: status === 'down' ? 0 : 200, responseMs: 12, redirectCount: 0, finalUrl: 'https://a.test', ...(status === 'down' ? { error: 'TIMEOUT' as const } : {}) })
const C = 'c'.repeat(24)
const P = 'b'.repeat(24)
const dir = { customers: [{ id: C, name: '客戶甲' }], projects: [{ id: P, name: '專案乙', customerId: C }] }
const site = (id: string) => ({ id, name: `站${id}`, url: `https://${id}.test`, category: 'project' as const, projectId: P, customerId: null })

function setup(prev: Record<string, MonitorStatus>, next: Record<string, MonitorStatus>, over: Partial<RunDeps> = {}) {
  const notify = vi.fn(async (_n: MonitorNotice) => true)
  const deps: RunDeps = {
    directory: async () => dir,
    listEnabled: async () => Object.keys(next).map(site),
    lastScheduled: async () => new Map(Object.entries(prev)),
    check: async url => result(next[new URL(url).hostname.split('.')[0]!]!),
    save: async rows => new Set(rows.map(r => r.siteId)),
    notify,
    ...over,
  }
  return { deps, notify }
}

it.each([[undefined, 'down', null], ['up', 'down', 'down'], ['warning', 'down', 'down'], ['down', 'down', null], ['down', 'up', 'recovered'], ['down', 'warning', 'recovered'], ['up', 'warning', null]] as const)('%s → %s：%s', (a, b, want) => {
  expect(transitionOf(a, b)).toBe(want)
})

describe('runScheduledChecks', () => {
  it('只通知變成異常與恢復的，並帶上名稱', async () => {
    const { deps, notify } = setup({ a: 'up', b: 'down', c: 'down', d: 'up' }, { a: 'down', b: 'up', c: 'down', d: 'warning', e: 'down' })
    expect(await runScheduledChecks(deps)).toEqual({ checked: 5, up: 1, warning: 1, down: 3, transitions: 2, notified: 2 })
    expect(notify.mock.calls.map(([n]) => [n.site.id, n.kind, n.customer, n.project])).toEqual([['a', 'down', '客戶甲', '專案乙'], ['b', 'recovered', '客戶甲', '專案乙']])
  })
  it('沒設 webhook：照樣檢查、不通知', async () => {
    const { deps } = setup({ a: 'up' }, { a: 'down' }, { notify: null })
    expect(await runScheduledChecks(deps)).toMatchObject({ checked: 1, transitions: 1, notified: 0 })
  })
  it('一個網站的檢查丟例外，其他照樣完成', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { deps } = setup({ a: 'up' }, { a: 'up', b: 'up' })
    const check = deps.check
    deps.check = async url => { if (url.includes('a.')) throw new Error('boom'); return check(url) }
    expect(await runScheduledChecks(deps)).toMatchObject({ checked: 2, up: 1, down: 1, notified: 1 })
    log.mockRestore()
  })
  it('沒有名稱資料也照跑；途中被刪的項目不通知', async () => {
    const { deps, notify } = setup({ a: 'up', b: 'up' }, { a: 'down', b: 'down' }, { directory: async () => null, save: async () => new Set(['a']) })
    expect(await runScheduledChecks(deps)).toMatchObject({ checked: 1, notified: 1 })
    expect(notify.mock.calls[0]![0]).toMatchObject({ customer: undefined, project: undefined })
  })
})

describe('Studio Core 名稱', () => {
  const config = { issuer: 'https://sc.test', clientId: 'es-console', clientSecret: 's:1' }
  it('帶 Basic 憑證讀取', async () => {
    const f = vi.fn(async () => Response.json(dir))
    expect(await fetchDirectory(config, f as never)).toEqual(dir)
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://sc.test/api/sso/directory')
    expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from('es-console:s%3A1').toString('base64')}`)
  })
  it.each([['404', () => new Response('', { status: 404 })], ['格式不對', () => Response.json({ customers: {} })], ['HTML', () => new Response('<html>')]])('%s 就丟錯，不當成空清單', async (_n, res) => {
    await expect(fetchDirectory(config, (async () => res()) as never)).rejects.toThrow()
  })
  it('parseDirectory 略過壞掉的項目', () => {
    expect(parseDirectory({ customers: [{ id: 1 }, null, { id: 'x', name: 'X' }], projects: [{ id: 'p', name: 'P' }] })).toEqual({ customers: [{ id: 'x', name: 'X' }], projects: [{ id: 'p', name: 'P', customerId: null }] })
    expect(parseDirectory(null)).toBeNull()
  })
  it('resolveNames：自己的客戶優先，再用專案的；找不到回 null', () => {
    expect(resolveNames({ projectId: P }, dir)).toEqual({ project: { id: P, name: '專案乙' }, customer: { id: C, name: '客戶甲' } })
    expect(resolveNames({ projectId: 'gone', customerId: 'gone' }, dir)).toEqual({ project: null, customer: null })
    expect(resolveNames({ customerId: C }, null)).toEqual({ project: null, customer: null })
  })
})

describe('Discord', () => {
  const hook = 'https://discord.com/api/webhooks/123/abc-DEF_1'
  const notice: MonitorNotice = { kind: 'down', site: { name: '@everyone <@1>', url: 'https://a.test', category: 'internal' }, result: result('down'), at: new Date(0) }
  it('只收 Discord 的 webhook 網址', () => {
    expect(parseWebhook(` ${hook} `)).toBe(hook)
    for (const bad of ['', undefined, 'http://discord.com/api/webhooks/1/a', 'https://discord.com.evil.test/api/webhooks/1/a', `${hook}?x=1`, 'https://discord.com/api/webhooks/1']) expect(parseWebhook(bad)).toBeNull()
  })
  it('不標任何人，欄位用中文', () => {
    const m = buildMessage(notice)
    expect(m.allowed_mentions).toEqual({ parse: [] })
    expect(m).not.toHaveProperty('content')
    expect(m.embeds[0]!.fields.map(f => [f.name, f.value])).toEqual([['網址', 'https://a.test'], ['分類', '自家網站'], ['錯誤', '連線逾時'], ['回應時間', '12 ms']])
  })
  it('失敗重試一次；兩次都失敗只記 log，不含網址', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const sleep = vi.fn(async () => {})
    const once = vi.fn().mockResolvedValueOnce(new Response('', { status: 429, headers: { 'retry-after': '3' } })).mockResolvedValueOnce(new Response(null, { status: 204 }))
    expect(await sendDiscord(hook, notice, { fetchImpl: once, sleep })).toBe(true)
    expect(sleep).toHaveBeenCalledWith(3000)
    expect(await sendDiscord(hook, notice, { fetchImpl: vi.fn(async () => { throw new Error(hook) }), sleep })).toBe(false)
    expect(JSON.stringify(log.mock.calls)).not.toContain('webhooks')
    log.mockRestore()
  })
})

describe('輸入檢查', () => {
  const ok = { name: ' 站 ', url: ' https://a.test/x ', category: 'project', projectId: P, customerId: '', notes: '', enabled: true }
  it('整理輸入', () => expect(parseMonitorSite(ok)).toEqual({ name: '站', url: 'https://a.test/x', category: 'project', projectId: P, customerId: null, notes: '', enabled: true }))
  it.each([[{ name: '' }], [{ url: 'ftp://a' }], [{ url: 'abc' }], [{ url: 'https://u:p@a.test' }], [{ category: 'x' }], [{ projectId: { $ne: 1 } , customerId: 'zz' }]])('擋下 %o', p => expect(() => parseMonitorSite({ ...ok, ...p })).toThrow())
  it('內網擋下，DNS 還沒設好放行', async () => {
    await expect(rejectPrivateUrl('https://a.test', async () => ['10.0.0.1'])).rejects.toThrow('內網')
    await expect(rejectPrivateUrl('https://a.test', async () => { throw Object.assign(new Error('x'), { code: 'ENOTFOUND' }) })).resolves.toBeUndefined()
  })
})

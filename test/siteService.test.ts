import { sanitizeChanges } from '../server/utils/audit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TOKEN_RESPONSE_HEADERS, createSite, parseCreateBody, parseKeyBody, parsePatchBody, rotateSiteToken, setSiteKey, updateSite } from '../layers/ai/server/utils/siteService'

const site = { site_id: 'sit', name: 'SIT', customer_id: 'es', status: 'active', quota_usd: 50, period_start: null, period_end: null, anthropic_key_last4: 'abcd', has_token: true, used_usd: 1, created_at: '' }
function deps(adminImpl: (p: string, i?: any) => any) {
  const audit = vi.fn(async () => {})
  return { d: { admin: vi.fn(async (p: string, i?: any) => adminImpl(p, i)), audit, ensureAuditStore: vi.fn(async () => {}), actor: { sub: 'u1', name: 'Les' }, ip: '1.2.3.4' }, audit }
}

describe('updateSite', () => {
  it('改額度記 site.update 與差異', async () => {
    const { d, audit } = deps((p, i) => (i?.method === 'PATCH' ? { ...site, quota_usd: 80 } : site))
    await updateSite(d, 'sit', { quota_usd: 80 })
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'site.update', target: 'sit', result: 'ok', changes: { quota_usd: [50, 80] } }))
  })
  it('只改 status 記 suspend', async () => {
    const { d, audit } = deps((p, i) => (i?.method === 'PATCH' ? { ...site, status: 'suspended' } : site))
    await updateSite(d, 'sit', { status: 'suspended' })
    expect(audit.mock.calls[0][0].action).toBe('site.suspend')
  })
  it('失敗也記一筆再丟出', async () => {
    const { d, audit } = deps((p, i) => { if (i?.method === 'PATCH') throw Object.assign(new Error('x'), { statusCode: 400, statusMessage: 'bad_request' }); return site })
    await expect(updateSite(d, 'sit', { quota_usd: -1 })).rejects.toBeTruthy()
    expect(audit.mock.calls[0][0]).toMatchObject({ result: 'error', errorCode: 'bad_request' })
  })
})

describe('密鑰不入紀錄', () => {
  it('設金鑰只記末四碼', async () => {
    const { d, audit } = deps((p, i) => (i?.method === 'PUT' ? { anthropic_key_last4: 'wxyz' } : site))
    await setSiteKey(d, 'sit', 'sk-ant-api03-SECRETVALUE-wxyz')
    expect(JSON.stringify(audit.mock.calls)).not.toContain('SECRETVALUE')
    expect(audit.mock.calls[0][0].changes).toEqual({ anthropic_key_last4: ['abcd', 'wxyz'] })
  })
  it('換發授權碼不記授權碼', async () => {
    const { d, audit } = deps(() => ({ token: 'esai_TOKENVALUE' }))
    const out = await rotateSiteToken(d, 'sit')
    expect(out.token).toBe('esai_TOKENVALUE')
    expect(JSON.stringify(audit.mock.calls)).not.toContain('TOKENVALUE')
  })
})

describe('createSite', () => {
  it('記 site.create，三欄位 [null, 值]', async () => {
    const { d, audit } = deps(() => site)
    await createSite(d, { site_id: 'sit', name: 'SIT', customer_id: 'es' })
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'site.create', target: 'sit', result: 'ok', changes: { site_id: [null, 'sit'], name: [null, 'SIT'], customer_id: [null, 'es'] } }))
  })
})

describe('路由輔助', () => {
  it('token 回應標頭為 no-store', () => {
    expect(TOKEN_RESPONSE_HEADERS).toEqual({ 'Cache-Control': 'no-store' })
  })
  it('PATCH 只留允許欄位，空的丟 400', () => {
    expect(parsePatchBody({ quota_usd: 5, evil: 1 })).toEqual({ quota_usd: 5 })
    expect(() => parsePatchBody({ evil: 1 })).toThrow()
    expect(() => parsePatchBody(null)).toThrow()
  })
  it('period 為 null 或非字串丟 400，字串照常轉送', () => {
    expect(() => parsePatchBody({ period_end: null })).toThrow()
    expect(() => parsePatchBody({ period_start: 5 })).toThrow()
    expect(parsePatchBody({ period_start: '2026-12-01T00:00:00Z' })).toEqual({ period_start: '2026-12-01T00:00:00Z' })
  })
  it('金鑰空白或非字串丟 400', () => {
    expect(() => parseKeyBody({ key: '  ' })).toThrow()
    expect(() => parseKeyBody({ key: 5 })).toThrow()
    expect(parseKeyBody({ key: ' abc ' })).toBe('abc')
  })
  it('POST 欄位必須是字串', () => {
    expect(() => parseCreateBody({ site_id: 'a', name: 1, customer_id: 'x' })).toThrow()
    expect(parseCreateBody({ site_id: 'sit', name: 'N', customer_id: 'c' })).toEqual({ site_id: 'sit', name: 'N', customer_id: 'c' })
  })
})

describe('token.post.ts 路由', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })
  it('實際執行 handler：回應帶 no-store 與授權碼', async () => {
    const headers: Record<string, string> = {}
    const audit = vi.fn(async () => {})
    const { assertSiteId } = await import('../layers/ai/server/utils/aiAdmin')
    vi.stubGlobal('defineEventHandler', (h: any) => h)
    vi.stubGlobal('requireConsoleUser', async () => ({ sub: 'u1', name: 'Les', loginAt: 0 }))
    vi.stubGlobal('assertSiteId', assertSiteId)
    vi.stubGlobal('getRouterParam', () => 'sit')
    vi.stubGlobal('setResponseHeader', (_e: unknown, k: string, v: string) => { headers[k] = v })
    vi.stubGlobal('siteDepsOf', () => ({ admin: async () => ({ token: 'esai_TOKENVALUE' }), audit, ensureAuditStore: async () => {}, actor: { sub: 'u1', name: 'Les' }, ip: '' }))
    const handler = (await import('../layers/ai/server/api/ai/sites/[id]/token.post')).default as any
    const out = await handler({})
    expect(out).toEqual({ token: 'esai_TOKENVALUE' })
    expect(headers['Cache-Control']).toBe('no-store')
    expect(JSON.stringify(audit.mock.calls)).not.toContain('TOKENVALUE')
  })
})

describe('parsePatchBody 驗證', () => {
  it('額度必須是有限且 >= 0 的數字', () => {
    for (const q of ['', null, Number.NaN, -1, '5', Infinity, {}]) expect(() => parsePatchBody({ quota_usd: q })).toThrow('額度必須是 0 以上的數字')
    expect(parsePatchBody({ quota_usd: 0 })).toEqual({ quota_usd: 0 })
    expect(parsePatchBody({ quota_usd: 12.5 })).toEqual({ quota_usd: 12.5 })
  })
  it('status 只收 active／suspended', () => {
    expect(() => parsePatchBody({ status: 'deleted' })).toThrow()
    expect(() => parsePatchBody({ status: 1 })).toThrow()
    expect(parsePatchBody({ status: 'suspended' })).toEqual({ status: 'suspended' })
  })
  it('name、customer_id 必須是字串', () => {
    expect(() => parsePatchBody({ name: 5 })).toThrow()
    expect(() => parsePatchBody({ customer_id: null })).toThrow()
    expect(parsePatchBody({ name: 'N', customer_id: 'c' })).toEqual({ name: 'N', customer_id: 'c' })
  })
})

describe('操作紀錄不可用', () => {
  it('每個寫入操作都 503 且不呼叫 es-ai', async () => {
    const admin = vi.fn(); const audit = vi.fn()
    const d: any = { admin, audit, ensureAuditStore: async () => { throw new Error('down') }, actor: { sub: 'u1', name: 'Les' }, ip: '' }
    const runs = [
      () => createSite(d, { site_id: 'sit', name: 'N', customer_id: 'c' }),
      () => updateSite(d, 'sit', { quota_usd: 1 }),
      () => setSiteKey(d, 'sit', 'k'),
      () => rotateSiteToken(d, 'sit'),
    ]
    for (const run of runs) await expect(run()).rejects.toMatchObject({ statusCode: 503, statusMessage: 'audit_unavailable' })
    expect(admin).not.toHaveBeenCalled()
    expect(audit).not.toHaveBeenCalled()
  })
})

describe('換發授權碼的紀錄', () => {
  it('記 rotated: [null, true]，且不會被 sanitizeChanges 濾掉', async () => {
    const { d, audit } = deps(() => ({ token: 'esai_X' }))
    await rotateSiteToken(d, 'sit')
    const changes = audit.mock.calls[0][0].changes
    expect(changes).toEqual({ rotated: [null, true] })
    expect(sanitizeChanges(changes)).toEqual({ rotated: [null, true] })
  })
})

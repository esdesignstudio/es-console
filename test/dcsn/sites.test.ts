import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../layers/dcsn/server/utils/session', async (orig) => ({ ...(await orig<typeof import('../../layers/dcsn/server/utils/session')>()), dropDcsnSession: vi.fn() }))

import { decryptSecret } from '../../layers/dcsn/server/utils/secret'
import { DcsnAuthError, dropDcsnSession } from '../../layers/dcsn/server/utils/session'
import {
  DCSN_ADMIN_ROLES, closeDcsnSite, createDcsnSite, openDcsnSite, siteCredentials, toSiteView, updateDcsnSite, verifyLoginWith,
  type SitesDeps,
} from '../../layers/dcsn/server/utils/sites'
import { startFakeDcsn, type FakeDcsn } from './fakeDcsn'
import { memSiteRepo } from './memRepo'

const KEY = 'k'.repeat(32)
const PW = 'secret-pw-123'
const input = { key: 'tsa-test', name: 'TSA 測試站', env: 'test' as const, backendUrl: 'https://93.184.216.34/some/path', username: 'console-bot', password: PW }

function setup(over: Partial<SitesDeps> = {}) {
  const repo = memSiteRepo()
  const audit = vi.fn(async () => {})
  const verifyLogin = vi.fn(async () => ({ role: 'developer' }))
  const deps: SitesDeps = {
    repo, audit, ensureAuditStore: vi.fn(async () => {}), actor: { sub: 'u1', name: 'Les' }, ip: '1.2.3.4', key: KEY, verifyLogin, ...over,
  }
  return { deps, repo, audit, verifyLogin }
}

beforeEach(() => vi.mocked(dropDcsnSession).mockClear())

describe('createDcsnSite', () => {
  it('網址非公開 → 400 且不登入', async () => {
    const { deps, verifyLogin, repo } = setup()
    await expect(createDcsnSite(deps, { ...input, backendUrl: 'http://127.0.0.1:8080' })).rejects.toMatchObject({ statusCode: 400, message: '後端網址必須是公開網址' })
    expect(verifyLogin).not.toHaveBeenCalled()
    expect(repo.rows).toHaveLength(0)
  })

  it('網址不是 http(s) → 400', async () => {
    const { deps } = setup()
    await expect(createDcsnSite(deps, { ...input, backendUrl: 'ftp://93.184.216.34' })).rejects.toMatchObject({ statusCode: 400, message: '後端網址必須是公開網址' })
  })

  it('新增：登入失敗 → 400「專用帳號登入失敗」，不存檔', async () => {
    const { deps, repo } = setup({ verifyLogin: async () => { throw new Error('LOGIN_FAILED') } })
    await expect(createDcsnSite(deps, input)).rejects.toMatchObject({ statusCode: 400, message: '專用帳號登入失敗' })
    expect(repo.rows).toHaveLength(0)
  })

  it('新增：站台開了兩步驟驗證 → 400 另外說明，不存檔', async () => {
    const { deps, repo } = setup({ verifyLogin: async () => { throw new DcsnAuthError('TWO_FACTOR_REQUIRED') } })
    await expect(createDcsnSite(deps, input)).rejects.toMatchObject({ statusCode: 400, message: '站台後台開了兩步驟驗證，專用帳號無法登入' })
    expect(repo.rows).toHaveLength(0)
  })

  it('新增：帳號被鎖 → 400 另外說明', async () => {
    const { deps } = setup({ verifyLogin: async () => { throw new DcsnAuthError('ACCOUNT_LOCKED') } })
    await expect(createDcsnSite(deps, input)).rejects.toMatchObject({ statusCode: 400, message: '專用帳號已被後台鎖定，請稍後再試' })
  })

  it.each(['admin', 'editor', ''])('新增：角色 %j 不是管理員 → 400「專用帳號不是管理員」', async (role) => {
    const { deps, repo } = setup({ verifyLogin: async () => ({ role }) })
    await expect(createDcsnSite(deps, input)).rejects.toMatchObject({ statusCode: 400, message: '專用帳號不是管理員' })
    expect(repo.rows).toHaveLength(0)
  })

  it('管理員角色只有 developer（2026-12-10 SIT 實測）', () => {
    expect(DCSN_ADMIN_ROLES).toEqual(['developer'])
  })

  it('欄位格式不對 → 400', async () => {
    const { deps } = setup()
    await expect(createDcsnSite(deps, { ...input, key: 'Bad Key' })).rejects.toMatchObject({ statusCode: 400 })
    await expect(createDcsnSite(deps, { ...input, env: 'x' as any })).rejects.toMatchObject({ statusCode: 400 })
  })

  it('新增成功：密碼加密存放，回傳不含密碼與密文，記 dcsn.site.create 且 changes 沒有 password', async () => {
    const { deps, repo, audit, verifyLogin } = setup()
    const view = await createDcsnSite(deps, input)
    expect(verifyLogin).toHaveBeenCalledWith({ backendUrl: 'https://93.184.216.34', username: 'console-bot', password: PW })
    const stored = repo.rows[0]!
    expect(stored.backendUrl).toBe('https://93.184.216.34')
    expect(stored.passwordEnc).not.toContain(PW)
    expect(decryptSecret(stored.passwordEnc, KEY)).toBe(PW)
    expect(stored.createdBy).toEqual({ sub: 'u1', name: 'Les' })
    expect(view).toMatchObject({ key: 'tsa-test', name: 'TSA 測試站', env: 'test', open: false, enabledUntil: null })
    expect(JSON.stringify(view)).not.toMatch(/password|passwordEnc/i)
    expect(JSON.stringify(view)).not.toContain(stored.passwordEnc)
    expect(audit).toHaveBeenCalledOnce()
    const a = (audit.mock.calls[0] as any)[0]
    expect(a).toMatchObject({ action: 'dcsn.site.create', module: 'dcsn', target: 'tsa-test', result: 'ok' })
    expect(Object.keys(a.changes).join()).not.toMatch(/password/i)
    expect(JSON.stringify(a)).not.toContain(PW)
    expect(JSON.stringify(a)).not.toContain(stored.passwordEnc)
  })

  it('key 重複 → 409', async () => {
    const { deps, repo } = setup()
    await createDcsnSite(deps, input)
    await expect(createDcsnSite(deps, input)).rejects.toMatchObject({ statusCode: 409 })
    expect(repo.rows).toHaveLength(1)
  })

  it('操作紀錄資料庫不可用 → 不執行操作', async () => {
    const { deps, repo, verifyLogin } = setup({ ensureAuditStore: async () => { throw new Error('down') } })
    await expect(createDcsnSite(deps, input)).rejects.toMatchObject({ statusCode: 503 })
    expect(verifyLogin).not.toHaveBeenCalled()
    expect(repo.rows).toHaveLength(0)
  })
})

describe('openDcsnSite / closeDcsnSite', () => {
  it('打開 4 小時 → enabledUntil ≈ now+4h；hours 不是 1/4/8 → 400', async () => {
    const { deps, audit } = setup()
    const { id } = await createDcsnSite(deps, input)
    audit.mockClear()
    const before = Date.now()
    const view = await openDcsnSite(deps, id, 4)
    const until = new Date(view.enabledUntil!).getTime()
    expect(until).toBeGreaterThanOrEqual(before + 4 * 3600_000)
    expect(until).toBeLessThanOrEqual(Date.now() + 4 * 3600_000)
    expect(view.open).toBe(true)
    expect((audit.mock.calls[0] as any)[0]).toMatchObject({ action: 'dcsn.site.open', target: 'tsa-test', changes: { enabledUntil: [null, view.enabledUntil] } })
    await expect(openDcsnSite(deps, id, 3 as any)).rejects.toMatchObject({ statusCode: 400 })
  })

  it('關閉 → enabledUntil 為 null，記 dcsn.site.close', async () => {
    const { deps, audit } = setup()
    const { id } = await createDcsnSite(deps, input)
    const opened = await openDcsnSite(deps, id, 1)
    audit.mockClear()
    const view = await closeDcsnSite(deps, id)
    expect(view).toMatchObject({ open: false, enabledUntil: null })
    expect((audit.mock.calls[0] as any)[0]).toMatchObject({ action: 'dcsn.site.close', changes: { enabledUntil: [opened.enabledUntil, null] } })
  })

  it('站台不存在 → 404', async () => {
    const { deps } = setup()
    await expect(openDcsnSite(deps, 'nope', 4)).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('updateDcsnSite', () => {
  it('改密碼 → 重新驗證並 dropSession，密碼換成新的密文', async () => {
    const { deps, repo, verifyLogin, audit } = setup()
    const { id } = await createDcsnSite(deps, input)
    verifyLogin.mockClear(); audit.mockClear()
    await updateDcsnSite(deps, id, { password: 'new-pw-456' })
    expect(verifyLogin).toHaveBeenCalledWith({ backendUrl: 'https://93.184.216.34', username: 'console-bot', password: 'new-pw-456' })
    expect(dropDcsnSession).toHaveBeenCalledWith(id)
    expect(decryptSecret(repo.rows[0]!.passwordEnc, KEY)).toBe('new-pw-456')
    const a = (audit.mock.calls[0] as any)[0]
    expect(a.action).toBe('dcsn.site.update')
    expect(JSON.stringify(a)).not.toContain('new-pw-456')
    expect(Object.keys(a.changes ?? {}).join()).not.toMatch(/password/i)
  })

  it('只改名稱 → 不重新驗證、不 dropSession', async () => {
    const { deps, verifyLogin } = setup()
    const { id } = await createDcsnSite(deps, input)
    verifyLogin.mockClear()
    const v = await updateDcsnSite(deps, id, { name: '新名稱' })
    expect(v.name).toBe('新名稱')
    expect(verifyLogin).not.toHaveBeenCalled()
    expect(dropDcsnSession).not.toHaveBeenCalled()
  })

  it('改網址沿用舊密碼驗證；新網址非公開 → 400', async () => {
    const { deps, verifyLogin } = setup()
    const { id } = await createDcsnSite(deps, input)
    verifyLogin.mockClear()
    await updateDcsnSite(deps, id, { backendUrl: 'https://93.184.216.35/x' })
    expect(verifyLogin).toHaveBeenCalledWith({ backendUrl: 'https://93.184.216.35', username: 'console-bot', password: PW })
    await expect(updateDcsnSite(deps, id, { backendUrl: 'http://10.0.0.1' })).rejects.toMatchObject({ statusCode: 400, message: '後端網址必須是公開網址' })
  })

  it('新密碼登入失敗 → 400 且不更動', async () => {
    const { deps, repo } = setup()
    const { id } = await createDcsnSite(deps, input)
    const enc = repo.rows[0]!.passwordEnc
    deps.verifyLogin = async () => { throw new Error('x') }
    await expect(updateDcsnSite(deps, id, { password: 'bad' })).rejects.toMatchObject({ statusCode: 400, message: '專用帳號登入失敗' })
    expect(repo.rows[0]!.passwordEnc).toBe(enc)
    expect(dropDcsnSession).not.toHaveBeenCalled()
  })
})

describe('檢視與憑證', () => {
  it('toSiteView 逾期視為關閉；siteCredentials 帶密文', async () => {
    const { deps, repo } = setup()
    await createDcsnSite(deps, input)
    const doc = { ...repo.rows[0]!, enabledUntil: new Date(Date.now() - 1000) }
    expect(toSiteView(doc).open).toBe(false)
    expect(siteCredentials(doc)).toEqual({ siteId: doc.id, backendUrl: doc.backendUrl, username: 'console-bot', passwordEnc: doc.passwordEnc })
  })
})

describe('verifyLoginWith（真的打假伺服器）', () => {
  let fake: FakeDcsn
  beforeAll(async () => {
    process.env.TOOLS_ALLOW_PRIVATE = '1'
    fake = await startFakeDcsn({ users: { boss: { password: PW, role: 'editor' }, dev: { password: PW, role: DCSN_ADMIN_ROLES[0] } } })
  })
  afterAll(async () => { delete process.env.TOOLS_ALLOW_PRIVATE; await fake.close() })

  it('回傳角色；不快取 session；密碼錯就丟錯', async () => {
    await expect(verifyLoginWith(KEY, { backendUrl: fake.base, username: 'boss', password: PW })).resolves.toEqual({ role: 'editor' })
    await expect(verifyLoginWith(KEY, { backendUrl: fake.base, username: 'dev', password: PW })).resolves.toEqual({ role: 'developer' })
    await expect(verifyLoginWith(KEY, { backendUrl: fake.base, username: 'boss', password: 'wrong' })).rejects.toBeTruthy()
  })
})

describe('verifyLoginWith：新版臘腸狗（cookie 登入）', () => {
  let fake: FakeDcsn
  let fake2fa: FakeDcsn
  beforeAll(async () => {
    process.env.TOOLS_ALLOW_PRIVATE = '1'
    const users = { dev: { password: PW, role: DCSN_ADMIN_ROLES[0] } }
    fake = await startFakeDcsn({ users, cookieAuth: true })
    fake2fa = await startFakeDcsn({ users, cookieAuth: true, twoFactor: true })
  })
  afterAll(async () => { delete process.env.TOOLS_ALLOW_PRIVATE; await fake.close(); await fake2fa.close() })

  it('登入回應沒有 token、只有 cookie 也能驗證成功', async () => {
    await expect(verifyLoginWith(KEY, { backendUrl: fake.base, username: 'dev', password: PW })).resolves.toEqual({ role: 'developer' })
  })

  it('開了兩步驟驗證 → TWO_FACTOR_REQUIRED', async () => {
    await expect(verifyLoginWith(KEY, { backendUrl: fake2fa.base, username: 'dev', password: PW })).rejects.toMatchObject({ code: 'TWO_FACTOR_REQUIRED' })
  })
})

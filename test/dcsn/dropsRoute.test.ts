import { beforeAll, describe, expect, it, vi } from 'vitest'
import { fakeEvent, stubNitroGlobals } from '../figma-capture/nitroGlobals'
import { fsDropFiles } from '../../layers/dcsn/server/utils/media'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memDropRepo } from './memRepo'

const drops = memDropRepo()
const audit = vi.fn(async () => {})
let post: (e: any) => Promise<any>
let get: (e: any) => Promise<any>
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('x')])
let user = { sub: 'u1', name: 'PM', loginAt: 0 }

beforeAll(async () => {
  const files = fsDropFiles(await mkdtemp(join(tmpdir(), 'dcsn-drops-route-')))
  vi.doMock('../../layers/dcsn/server/utils/deps', () => ({ dcsnDepsOf: () => ({ drops, files, audit, ensureAuditStore: async () => {}, ip: '1.1.1.1' }) }))
  stubNitroGlobals({})
  vi.stubGlobal('requireConsoleUser', async () => user)
  vi.stubGlobal('setResponseHeader', () => {})
  post = (await import('../../layers/dcsn/server/api/dcsn/drops/index.post')).default as any
  get = (await import('../../layers/dcsn/server/api/dcsn/drops/index.get')).default as any
})

describe('/api/dcsn/drops', () => {
  it('沒有 Content-Length（chunked）→ 413；超過上限 → 413', async () => {
    await expect(post(fakeEvent({ parts: [] }))).rejects.toMatchObject({ statusCode: 413 })
    await expect(post(fakeEvent({ headers: { 'content-length': String(300 * 1024 * 1024) }, parts: [] }))).rejects.toMatchObject({ statusCode: 413 })
  })

  it('上傳 → 回 [{code, filename, expiresAt}]；GET 只回自己的', async () => {
    const out = await post(fakeEvent({ headers: { 'content-length': '1000' }, parts: [{ name: 'files', filename: 'a.jpg', data: PNG }, { name: 'note', data: Buffer.from('x') }] }))
    expect(out).toHaveLength(1)
    expect(Object.keys(out[0]).sort()).toEqual(['code', 'expiresAt', 'filename'])
    expect(out[0].filename).toBe('a.png')
    user = { sub: 'u2', name: '別人', loginAt: 0 }
    expect(await get(fakeEvent())).toEqual([])
    user = { sub: 'u1', name: 'PM', loginAt: 0 }
    expect((await get(fakeEvent())).map((d: any) => d.code)).toEqual([out[0].code])
  })

  it('HTML 內容 → 400', async () => {
    await expect(post(fakeEvent({ headers: { 'content-length': '1000' }, parts: [{ name: 'files', filename: 'a.png', data: Buffer.from('<html></html>') }] }))).rejects.toMatchObject({ statusCode: 400 })
  })
})

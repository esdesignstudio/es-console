import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isEnabledFlag } from '~~/layers/tools/shared/figma-capture/enabled'
import { fakeEvent, stubNitroGlobals } from './nitroGlobals'

const create = vi.hoisted(() => vi.fn())
const enqueue = vi.hoisted(() => vi.fn())
vi.mock('~~/layers/tools/server/models/FigmaCapture', () => ({ default: { create } }))
vi.mock('~~/server/utils/db', () => ({ connectDb: async () => {} }))
vi.mock('~~/layers/tools/server/utils/toolsUser', () => ({ requireToolsUser: async () => ({ user: { _id: 'u1', username: 'figtest' } }) }))
vi.mock('~~/layers/tools/server/utils/figmaCapture/queue', () => ({ enqueueCapture: enqueue }))

const globals = stubNitroGlobals()
const { default: post } = await import('~~/layers/tools/server/api/tools/figma-capture/index.post') as unknown as { default: (e: unknown) => Promise<any> }

describe('isEnabledFlag', () => {
  it.each([true, 1, '1', 'true', 'TRUE'])('%s → 開啟', (v) => { expect(isEnabledFlag(v)).toBe(true) })
  it.each([false, 0, '0', 'false', '', undefined, null, 'yes'])('%s → 關閉', (v) => { expect(isEnabledFlag(v)).toBe(false) })
})

describe('POST /api/tools/figma-capture 的開關', () => {
  beforeEach(() => { create.mockReset(); enqueue.mockReset() })

  it('未啟用 → 503「網頁轉 Figma 尚未啟用」，不建立紀錄', async () => {
    globals.config = { figmaCaptureEnabled: 'false' }
    await expect(post(fakeEvent({ body: { url: 'https://93.184.216.34/' } })))
      .rejects.toMatchObject({ statusCode: 503, statusMessage: '網頁轉 Figma 尚未啟用' })
    expect(create).not.toHaveBeenCalled()
    expect(enqueue).not.toHaveBeenCalled()
  })

  it('沒設定（預設）也是關閉', async () => {
    globals.config = {}
    await expect(post(fakeEvent({ body: { url: 'https://93.184.216.34/' } }))).rejects.toMatchObject({ statusCode: 503 })
  })

  it('啟用 → 建立並排入佇列', async () => {
    globals.config = { figmaCaptureEnabled: true }
    create.mockResolvedValueOnce({ _id: 'abc', importCode: 'CODE1234' })
    const res = await post(fakeEvent({ body: { url: 'https://93.184.216.34/' } }))
    expect(res).toEqual({ success: true, data: { id: 'abc', importCode: 'CODE1234' } })
    expect(enqueue).toHaveBeenCalledWith('abc')
  })
})

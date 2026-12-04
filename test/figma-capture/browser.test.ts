import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stubNitroGlobals } from './nitroGlobals'

const connect = vi.hoisted(() => vi.fn())
vi.mock('puppeteer-core', () => ({ default: { connect } }))

stubNitroGlobals({ figmaCaptureBrowserWs: 'ws://browser:3000?token=t' })
const { withBrowser, browserEndpoint } = await import('~~/layers/tools/server/utils/figmaCapture/browser')

const launchOf = (endpoint: string) => JSON.parse(new URL(endpoint).searchParams.get('launch') || 'null')

const BLOCK = '--block-new-web-contents'

describe('browserEndpoint（真實視窗開成目標尺寸、擋彈出視窗）', () => {
  it('在既有 query 後面加 launch 參數，保留 token', () => {
    const u = new URL(browserEndpoint('ws://browser:3000?token=t', { width: 1440, height: 900 }))
    expect(u.searchParams.get('token')).toBe('t')
    expect(launchOf(u.toString())).toEqual({ args: [BLOCK, '--window-size=1440,900'] })
  })

  it('沒有 query 的網址也能加', () => {
    expect(launchOf(browserEndpoint('ws://browser:3000', { width: 390, height: 844 }))).toEqual({ args: [BLOCK, '--window-size=390,844'] })
  })

  it('沒給尺寸仍帶擋彈出視窗的參數', () => {
    const u = new URL(browserEndpoint('ws://browser:3000?token=t'))
    expect(u.searchParams.get('token')).toBe('t')
    expect(launchOf(u.toString())).toEqual({ args: [BLOCK] })
  })
})

function fakeBrowser(name: string) {
  return { name, connected: true, process: () => null, disconnect: vi.fn(async () => {}), close: vi.fn(async () => {}) }
}

describe('withBrowser（每筆擷取各自連線）', () => {
  beforeEach(() => { connect.mockReset() })

  it('連續兩筆各自 connect，前一筆結束就斷線', async () => {
    const a = fakeBrowser('a')
    const b = fakeBrowser('b')
    connect.mockResolvedValueOnce(a).mockResolvedValueOnce(b)

    const first = await withBrowser(async br => br)
    expect(first).toBe(a)
    expect(a.disconnect).toHaveBeenCalledTimes(1)

    const second = await withBrowser(async (br) => {
      expect(a.disconnect).toHaveBeenCalledTimes(1)
      return br
    })
    expect(second).toBe(b)
    expect(connect).toHaveBeenCalledTimes(2)
    const last = connect.mock.calls[1]![0]
    expect(last.defaultViewport).toBeNull()
    expect(new URL(last.browserWSEndpoint).searchParams.get('token')).toBe('t')
    expect(launchOf(last.browserWSEndpoint)).toEqual({ args: [BLOCK] })
    expect(b.disconnect).toHaveBeenCalledTimes(1)
  })

  it('帶尺寸時用該尺寸開視窗，且不套 puppeteer 預設的 800×600', async () => {
    const a = fakeBrowser('a')
    connect.mockResolvedValueOnce(a)
    await withBrowser(async () => {}, { width: 1440, height: 900 })
    const opts = connect.mock.calls[0]![0]
    expect(opts.defaultViewport).toBeNull()
    expect(launchOf(opts.browserWSEndpoint)).toEqual({ args: [BLOCK, '--window-size=1440,900'] })
  })

  it('工作丟例外也會斷線', async () => {
    const a = fakeBrowser('a')
    connect.mockResolvedValueOnce(a)
    await expect(withBrowser(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(a.disconnect).toHaveBeenCalledTimes(1)
  })

  it('自己 launch 的（有 process）用 close 關掉', async () => {
    const a = { ...fakeBrowser('a'), process: () => ({ pid: 1 }) }
    connect.mockResolvedValueOnce(a)
    await withBrowser(async () => {})
    expect(a.close).toHaveBeenCalledTimes(1)
    expect(a.disconnect).not.toHaveBeenCalled()
  })
})

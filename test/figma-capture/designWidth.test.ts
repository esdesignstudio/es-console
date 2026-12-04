import type { Browser } from 'puppeteer-core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WindowSize } from '~~/layers/tools/server/utils/figmaCapture/browser'

const openCapturePage = vi.hoisted(() => vi.fn())
const layoutWidthMatches = vi.hoisted(() => vi.fn())
vi.mock('~~/layers/tools/server/utils/figmaCapture/capture', async (orig) => {
  const real = await orig<typeof import('~~/layers/tools/server/utils/figmaCapture/capture')>()
  openCapturePage.mockImplementation(real.openCapturePage)
  layoutWidthMatches.mockImplementation(real.layoutWidthMatches)
  return { ...real, openCapturePage, layoutWidthMatches }
})

const { clampDesignWidth, detectDesignWidth, metaViewportWidth } = await import('~~/layers/tools/server/utils/figmaCapture/designWidth')

/** 假的 withBrowser：每次都把同一個 fake 交給 fn，並記下要求的視窗尺寸 */
function fakeConnect(fake: unknown) {
  const sizes: WindowSize[] = []
  const connect = vi.fn(<T>(fn: (b: Browser) => Promise<T>, size: WindowSize) => {
    sizes.push(size)
    return fn(fake as Browser)
  })
  return { connect, sizes }
}

describe('metaViewportWidth', () => {
  it('讀出 width=<數字>', () => {
    expect(metaViewportWidth('<meta name="viewport" content="width=360, initial-scale=1">')).toBe(360)
    expect(metaViewportWidth('<head><META NAME=viewport CONTENT="initial-scale=1,width=1440"></head>')).toBe(1440)
  })

  it('width=device-width、沒有 width、沒有 meta → null', () => {
    expect(metaViewportWidth('<meta name="viewport" content="width=device-width">')).toBeNull()
    expect(metaViewportWidth('<meta name="viewport" content="initial-scale=1">')).toBeNull()
    expect(metaViewportWidth('<html><head><title>x</title></head></html>')).toBeNull()
    expect(metaViewportWidth('<meta name="description" content="width=360">')).toBeNull()
  })

  it('content 在 name 前面也能解析', () => {
    expect(metaViewportWidth(`<meta content='width=375' name='viewport'>`)).toBe(375)
  })
})

describe('clampDesignWidth', () => {
  it.each([[1, null], [319, null], [320, 320], [2560, 2560], [2561, null], [null, null]] as const)('%s → %s', (w, expected) => {
    expect(clampDesignWidth(w)).toBe(expected)
  })
})

describe('detectDesignWidth（meta）', () => {
  it('meta 有寬度 → 直接用，不開瀏覽器；超出 320–2560 → null（流體）', async () => {
    const { connect } = fakeConnect({})
    expect(await detectDesignWidth('<meta name="viewport" content="width=360">', { connect })).toBe(360)
    expect(await detectDesignWidth('<meta name="viewport" content="width=10000">', { connect })).toBeNull()
    expect(connect).not.toHaveBeenCalled()
  })
})

describe('detectDesignWidth（量測連線）', () => {
  const html = '<html><body><div>x</div></body></html>'
  const fake = { createBrowserContext: async () => ({ close: async () => {} }) }
  afterEach(() => {
    layoutWidthMatches.mockReset()
    openCapturePage.mockReset()
  })

  function stubPage(blockWidth: number) {
    openCapturePage.mockImplementation(async (_c: unknown, _u: string, _vp: string, o: { width: number }) =>
      ({ page: { evaluate: async () => blockWidth }, width: o.width }))
  }

  it('每次量測各開一條符合尺寸的連線；手機量測寬度沒生效 → 換新連線重試一次 → 固定寬', async () => {
    stubPage(360)
    layoutWidthMatches
      .mockResolvedValueOnce({ matches: true, innerWidth: 2560 })
      .mockResolvedValueOnce({ matches: false, innerWidth: 800 })
      .mockResolvedValueOnce({ matches: true, innerWidth: 390 })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { connect, sizes } = fakeConnect(fake)
    expect(await detectDesignWidth(html, { connect })).toBe(360)
    expect(sizes).toEqual([{ width: 2560, height: 900 }, { width: 390, height: 844 }, { width: 390, height: 844 }])
    errSpy.mockRestore()
  })

  it('重試後寬度仍沒生效 → null', async () => {
    stubPage(360)
    layoutWidthMatches.mockResolvedValue({ matches: false, innerWidth: 800 })
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { connect, sizes } = fakeConnect(fake)
    expect(await detectDesignWidth(html, { connect })).toBeNull()
    expect(sizes).toEqual([{ width: 2560, height: 900 }, { width: 2560, height: 900 }])
    errSpy.mockRestore()
  })

  it('量到的固定寬超出 320–2560 → null', async () => {
    stubPage(300)
    layoutWidthMatches.mockResolvedValue({ matches: true, innerWidth: 0 })
    const { connect } = fakeConnect(fake)
    expect(await detectDesignWidth(html, { connect })).toBeNull()
  })
})

describe('detectDesignWidth（瀏覽器卡住）', () => {
  const never = () => new Promise<never>(() => {})
  const html = '<html><body><div>x</div></body></html>'

  async function withFakeTimers(fn: () => Promise<void>) {
    vi.useFakeTimers()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try { await fn() } finally {
      errSpy.mockRestore()
      vi.useRealTimers()
    }
  }

  it('createBrowserContext 15 秒沒回應 → null、釋放連線；之後才開好的 context 會被關掉', () => withFakeTimers(async () => {
    const close = vi.fn(async () => {})
    const disconnect = vi.fn(async () => {})
    const fake = {
      createBrowserContext: () => new Promise(r => setTimeout(() => r({ close }), 20_000)),
      process: () => null, disconnect,
    }
    const p = detectDesignWidth(html, fakeConnect(fake))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await p).toBeNull()
    expect(disconnect).toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(close).toHaveBeenCalled()
  }))

  it('context.close 10 秒沒回應不會卡住，並釋放連線', () => withFakeTimers(async () => {
    const disconnect = vi.fn(async () => {})
    const context = { newPage: async () => { throw new Error('boom') }, close: never }
    const fake = { createBrowserContext: async () => context, process: () => null, disconnect }
    const p = detectDesignWidth(html, fakeConnect(fake))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await p).toBeNull()
    expect(disconnect).toHaveBeenCalled()
  }))

  it('兩次量測合計 60 秒的期限：連線一直開不起來 → 60 秒時回 null', () => withFakeTimers(async () => {
    const connect = vi.fn(() => never())
    let settled = false
    const p = detectDesignWidth(html, { connect }).then((v) => { settled = true; return v })
    await vi.advanceTimersByTimeAsync(59_999)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await p).toBeNull()
  }))

  it('期限是兩次量測共用：桌機量 40 秒、手機量測卡住 → 60 秒時回 null', () => withFakeTimers(async () => {
    const delayed = <T>(ms: number, v: T) => new Promise<T>(r => setTimeout(() => r(v), ms))
    openCapturePage.mockImplementation(async (_c: unknown, _u: string, vp: string, o: { width: number }) =>
      vp === 'desktop' ? delayed(40_000, { page: { evaluate: async () => 360 }, width: o.width }) : never())
    layoutWidthMatches.mockResolvedValue({ matches: true, innerWidth: 0 })
    const fake = { createBrowserContext: async () => ({ close: async () => {} }) }
    let settled = false
    const p = detectDesignWidth(html, fakeConnect(fake)).then((v) => { settled = true; return v })
    await vi.advanceTimersByTimeAsync(59_000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await p).toBeNull()
    openCapturePage.mockReset()
    layoutWidthMatches.mockReset()
  }))
})

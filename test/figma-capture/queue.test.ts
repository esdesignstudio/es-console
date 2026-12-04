import { describe, it, expect, beforeEach, vi } from 'vitest'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('capture queue', () => {
  beforeEach(() => { vi.resetModules() })

  it('依序 FIFO、區間不重疊，runner throw 不影響後續', async () => {
    const { enqueueCapture, setCaptureRunner, queueSnapshot } = await import('~~/layers/tools/server/utils/figmaCapture/queue')
    const log: { id: string; start: number; end: number }[] = []
    setCaptureRunner(async (id) => {
      const start = Date.now()
      await sleep(50)
      log.push({ id, start, end: Date.now() })
      if (id === 'b') throw new Error('boom')
    })
    enqueueCapture('a'); enqueueCapture('b'); enqueueCapture('c')
    expect(queueSnapshot().running).toBe('a')
    expect(queueSnapshot().waiting).toEqual(['b', 'c'])
    while (log.length < 3) await sleep(10)
    expect(log.map(l => l.id)).toEqual(['a', 'b', 'c'])
    expect(log[1]!.start).toBeGreaterThanOrEqual(log[0]!.end)
    expect(log[2]!.start).toBeGreaterThanOrEqual(log[1]!.end)
    await sleep(5)
    expect(queueSnapshot()).toEqual({ running: null, waiting: [] })
  })

  it('尚未設定 runner 時保留等待，設定後開始處理', async () => {
    const { enqueueCapture, setCaptureRunner, queueSnapshot } = await import('~~/layers/tools/server/utils/figmaCapture/queue')
    enqueueCapture('x')
    expect(queueSnapshot()).toEqual({ running: null, waiting: ['x'] })
    const ran: string[] = []
    setCaptureRunner(async (id) => { ran.push(id) })
    await sleep(20)
    expect(ran).toEqual(['x'])
  })
})

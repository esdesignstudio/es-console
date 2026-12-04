import type { Page } from 'puppeteer-core'
import { describe, expect, it } from 'vitest'
import type { RawNode } from '~~/layers/tools/shared/figma-capture/types'
import { measureHover } from '~~/layers/tools/server/utils/figmaCapture/hover'

const node = (): RawNode => ({
  id: 1, tag: 'button', classList: [], path: 'body > button', rect: { x: 0, y: 0, width: 10, height: 10 },
  style: {}, children: [],
} as unknown as RawNode)

describe('measureHover（假頁面）', () => {
  it('逾時放棄後，晚到的結果不會再寫進 n.hover', async () => {
    const n = node()
    let calls = 0
    const cdp = { send: async (m: string) => (m === 'DOM.getDocument' ? { root: { nodeId: 1 } } : m === 'DOM.querySelector' ? { nodeId: 2 } : {}), detach: async () => {} }
    const page = {
      createCDPSession: async () => cdp,
      // 第一次（hover 前）立刻回；第二次（hover 後）拖過 budget 才回，且顏色不同
      evaluate: async () => {
        calls++
        if (calls === 1) return { 'body > button': { color: 'red' } }
        await new Promise(r => setTimeout(r, 150))
        return { 'body > button': { color: 'blue' } }
      },
    } as unknown as Page
    const r = await measureHover(page, n, { budgetMs: 50 })
    expect(r.timedOut).toBe(true)
    expect(r.measured).toBe(0)
    await new Promise(r => setTimeout(r, 250))
    expect(n.hover).toBeUndefined()
  })
})

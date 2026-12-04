import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer, { type Browser, type Page } from 'puppeteer'
import type { Page as CorePage } from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CaptureDoc, RawNode } from '~~/layers/tools/shared/figma-capture/types'
import { extractInPage, freezeAnimationsInPage } from '~~/layers/tools/server/utils/figmaCapture/extract.inpage'
import { measureHover } from '~~/layers/tools/server/utils/figmaCapture/hover'
import { toDrawDocV2 } from '~~/layers/tools/server/utils/figmaCapture/toDrawV2'

const FIXTURES = fileURLToPath(new URL('../fixtures/figma-capture/', import.meta.url))
const TIMEOUT = 60_000

let server: Server
let browser: Browser
let base = ''

beforeAll(async () => {
  server = createServer(async (req, res) => {
    try {
      const body = await readFile(join(FIXTURES, (req.url ?? '/').split('?')[0]!))
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  browser = await puppeteer.launch({ headless: true })
}, TIMEOUT)

afterAll(async () => {
  await browser?.close()
  await new Promise<void>(r => (server ? server.close(() => r()) : r()))
})

function walk(n: RawNode, out: RawNode[] = []): RawNode[] {
  out.push(n)
  for (const c of n.children) walk(c, out)
  return out
}

async function open(): Promise<{ page: Page; root: RawNode }> {
  const page = await browser.newPage()
  await page.setViewport({ width: 1280, height: 900 })
  await page.goto(`${base}/hover.html`, { waitUntil: 'networkidle0' })
  await page.evaluate(freezeAnimationsInPage)
  const ex = await page.evaluate(extractInPage, { viewport: 'desktop' })
  return { page, root: ex.root }
}

describe('measureHover（hover.html）', () => {
  it('按鈕的 hover 背景色被記下', async () => {
    const { page, root } = await open()
    try {
      await measureHover(page, root)
      const btn = walk(root).find(n => n.elId === 'btn')!
      expect(btn.hover![btn.path]!['background-color']).toBe('rgb(47, 122, 64)')
    } finally { await page.close() }
  }, TIMEOUT)

  it('卡片 hover 時自己的陰影、子孫 h3 的顏色都記在卡片的 hover 裡', async () => {
    const { page, root } = await open()
    try {
      await measureHover(page, root)
      const nodes = walk(root)
      const card = nodes.find(n => n.classList.includes('card'))!
      const h3 = nodes.find(n => n.tag === 'h3')!
      expect(card.style.cursor).toBe('pointer')
      expect(card.hover![card.path]!['box-shadow']).toContain('rgba(0, 0, 0, 0.2)')
      expect(card.hover![h3.path]!['color']).toBe('rgb(64, 155, 84)')
      expect(card.hover![nodes.find(n => n.tag === 'p')!.path]).toBeUndefined()
    } finally { await page.close() }
  }, TIMEOUT)

  it('沒有 hover 效果的連結沒有 hover 欄位', async () => {
    const { page, root } = await open()
    try {
      const r = await measureHover(page, root)
      expect(r.measured).toBeGreaterThanOrEqual(3)
      expect(walk(root).find(n => n.elId === 'plain')!.hover).toBeUndefined()
    } finally { await page.close() }
  }, TIMEOUT)

  it('budgetMs: 1 → timedOut: true，不丟例外', async () => {
    const { page, root } = await open()
    try {
      const r = await measureHover(page, root, { budgetMs: 1 })
      expect(r.timedOut).toBe(true)
    } finally { await page.close() }
  }, TIMEOUT)

  it('卡住的頁面呼叫：在 budgetMs 內返回 timedOut: true', async () => {
    const { page, root } = await open()
    try {
      const stub = {
        createCDPSession: () => page.createCDPSession(),
        evaluate: () => new Promise(() => {}),
      } as unknown as CorePage
      const t0 = Date.now()
      const r = await measureHover(stub, root, { budgetMs: 300 })
      expect(r.timedOut).toBe(true)
      expect(Date.now() - t0).toBeLessThan(3000)
    } finally { await page.close() }
  }, TIMEOUT)

  it('cursor:pointer 容器的子孫不再當候選（最多量一次，涵蓋子孫）', async () => {
    const { page, root } = await open()
    try {
      const nodes = walk(root)
      const card = nodes.find(n => n.classList.includes('card'))!
      // 子孫繼承 cursor:pointer，並加一個 a 在卡片內
      for (const c of card.children) c.style.cursor = 'pointer'
      const r = await measureHover(page, root)
      // btn、card、plain = 3；card 內的 h3 / p 不另算
      expect(r.measured).toBe(3)
    } finally { await page.close() }
  }, TIMEOUT)
})

describe('hover.html：擷取 → 量 hover → toDrawDocV2', () => {
  it('有 hover 效果的按鈕成為元件，帶 Default 與 Hover variant', async () => {
    const { page } = await open()
    try {
      const ex = await page.evaluate(extractInPage, { viewport: 'desktop' })
      await measureHover(page, ex.root)
      const doc: CaptureDoc = {
        schemaVersion: 1, url: `${base}/hover.html`, capturedAt: new Date().toISOString(),
        viewports: {
          desktop: { viewport: 'desktop', width: 1280, pageHeight: ex.pageHeight, pageBackground: ex.pageBackground, fonts: ex.fonts, root: ex.root, ok: true },
        },
        images: {},
      }
      const v2 = toDrawDocV2(doc, { styles: true, components: true })
      const states = (v2.components ?? []).flatMap(c => c.variants.map(v => v.state))
      console.info(`[hover.html] components=${v2.components?.length} states=${states.join(',')}`)
      expect(states).toContain('Default')
      expect(states).toContain('Hover')
    } finally { await page.close() }
  }, TIMEOUT)
})


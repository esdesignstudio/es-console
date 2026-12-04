import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer, { type Browser, type Page } from 'puppeteer'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { CaptureDoc, MotionInfo, RawNode, ViewportKey } from '~~/layers/tools/shared/figma-capture/types'
import { parseColor } from '~~/layers/tools/server/utils/figmaCapture/css'
import { collectKeyframesInPage, collectMotionInPage, extractInPage, freezeAnimationsInPage } from '~~/layers/tools/server/utils/figmaCapture/extract.inpage'
import { toDrawDoc } from '~~/layers/tools/server/utils/figmaCapture/toDraw'
import { toDrawDocV2 } from '~~/layers/tools/server/utils/figmaCapture/toDrawV2'
import type { DrawNode, DrawPaint } from '~~/layers/tools/shared/figma-capture/types'

const FIXTURES = fileURLToPath(new URL('../fixtures/figma-capture/', import.meta.url))
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml',
}
const TIMEOUT = 60_000

let server: Server
let browser: Browser
let base = ''

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const rel = normalize(decodeURIComponent((req.url ?? '/').split('?')[0]!)).replace(/^(\.\.[/\\])+/, '')
    try {
      const body = await readFile(join(FIXTURES, rel))
      res.writeHead(200, { 'content-type': TYPES[extname(rel)] ?? 'application/octet-stream' })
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

async function scrollThrough(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(window.innerHeight / 2))
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo(0, y)
      await new Promise(r => setTimeout(r, 80))
    }
    window.scrollTo(0, document.documentElement.scrollHeight)
    await new Promise(r => setTimeout(r, 150))
    window.scrollTo(0, 0)
  })
}

async function capture(width: number, viewport: ViewportKey, file = 'basic.html') {
  const page = await browser.newPage()
  try {
    await page.setViewport({ width, height: 900 })
    await page.goto(`${base}/${file}`, { waitUntil: 'networkidle0' })
    const motion = await page.evaluate(collectMotionInPage)
    const keyframes = await page.evaluate(collectKeyframesInPage)
    await scrollThrough(page)
    await new Promise(r => setTimeout(r, 1000))
    await page.evaluate(freezeAnimationsInPage)
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const result = await page.evaluate(extractInPage, { viewport })
    return { motion, keyframes, result }
  } finally {
    await page.close()
  }
}

function walk(n: RawNode, out: RawNode[] = []): RawNode[] {
  out.push(n)
  for (const c of n.children) walk(c, out)
  return out
}

describe('extractInPage（basic.html）', () => {
  let motion: Record<string, MotionInfo>
  let keyframes: Record<string, string>
  let result: Awaited<ReturnType<typeof capture>>['result']
  let nodes: RawNode[]
  const byId = (id: string) => nodes.find(n => n.elId === id)

  beforeAll(async () => {
    ({ motion, keyframes, result } = await capture(1440, 'desktop'))
    nodes = walk(result.root)
  }, TIMEOUT)

  it('data-aos 元素已播完進場，motion 表記下 transition 與屬性', () => {
    const aos = byId('aos')!
    expect(aos).toBeDefined()
    expect(aos.style.opacity).toBe('1')
    const m = motion[aos.path]!
    expect(m).toBeDefined()
    expect(m.transitions[0]!.duration).toBe('0.6s')
    expect(m.attrs['data-aos']).toBe('fade-up')
    expect(m.attrs['data-aos-delay']).toBe('100')
  })

  it('data-name 取為 dataName，data: 背景圖不存 base64 但 imageUrls 保留完整 data URL', () => {
    const n = byId('dn')!
    expect(n.dataName).toBe('價格區塊')
    expect(n.style['background-image']).not.toContain('base64')
    expect(n.style['background-image']).toBe('url(data:…)')
    expect(n.backgroundImageIds).toHaveLength(1)
    expect(result.imageUrls[n.backgroundImageIds![0]!]).toMatch(/^data:image\/png;base64,/)
  })

  it('background-clip: text 的漸層字仍是同一段文字，run 帶著漸層', () => {
    const h = byId('gradtext')!
    expect(h.text?.characters).toBe('自然的事\n需要更多人一起做')
    expect(h.children).toHaveLength(0)
    const first = h.text!.runs[0]!
    expect(first.style['background-clip']).toBe('text')
    expect(first.style['background-image']).toMatch(/^linear-gradient/)
  })

  it('@keyframes 內容被收集（無限旋轉的 spin）', () => {
    const spinner = byId('spinner')!
    expect(motion[spinner.path]!.animations[0]!.name).toBe('spin')
    expect(keyframes.spin).toBeDefined()
    expect(keyframes.spin).toContain('@keyframes spin')
    expect(keyframes.spin).toContain('rotate')
  })

  it('混合樣式段落是一個 text，多段 run 且含粗體', () => {
    const p = byId('mixed')!
    expect(p.text).toBeDefined()
    expect(p.children).toHaveLength(0)
    expect(p.text!.characters).toContain('粗體強調')
    expect(p.text!.runs.length).toBeGreaterThanOrEqual(3)
    expect(p.text!.runs.some(r => r.style['font-weight'] === '700')).toBe(true)
    const last = p.text!.runs[p.text!.runs.length - 1]!
    expect(last.end).toBe(p.text!.characters.length)
  })

  it('::before 裝飾線輸出為節點', () => {
    const before = nodes.find(n => n.tag === '::before')
    expect(before).toBeDefined()
    expect(before!.rect.width).toBeGreaterThan(0)
    expect(before!.style['background-color']).toBe('rgb(225, 29, 72)')
  })

  it('有動畫的 ::after 以凍結後的結束狀態量測', () => {
    const host = byId('grow')!
    const after = host.children.find(n => n.tag === '::after')
    expect(after).toBeDefined()
    expect(after!.path).toBe(`${host.path}::after`)
    expect(after!.rect.width).toBeCloseTo(64, 0)
  })

  it('lazy 圖片有對應 URL', () => {
    const img = byId('lazy')!
    expect(img.image).toBeDefined()
    expect(result.imageUrls[img.image!.imageId]).toBe(`${base}/images/lazy.webp`)
    expect(img.rect.y).toBeGreaterThan(900)
  })

  it('background-image 的 url() 也記到 imageUrls', () => {
    const pattern = nodes.find(n => n.classList.includes('pattern'))!
    expect(pattern.backgroundImageIds).toHaveLength(1)
    expect(result.imageUrls[pattern.backgroundImageIds![0]!]).toBe(`${base}/images/pattern.png`)
  })

  it('inline SVG 取代 currentColor', () => {
    const svg = byId('icon')!
    expect(svg.svg).toBeDefined()
    expect(svg.svg).not.toContain('currentColor')
    expect(svg.svg).toContain('rgb(225, 29, 72)')
    expect(svg.children).toHaveLength(0)
  })

  it('inline SVG 套用 CSS 算出的顏色、旋轉與 px 尺寸（teamt5 箭頭 icon）', () => {
    const svg = byId('arrow')!.svg!
    // path 的 fill 屬性寫死 #323232，但 CSS 改成 currentColor（白）：要以算出來的顏色為準
    expect(svg).not.toContain('#323232')
    expect(svg).toMatch(/<path[^>]*fill="rgb\(255, 255, 255\)"/)
    // CSS transform: rotate(90deg) 轉成 SVG 內部 transform，根節點不留 CSS transform
    expect(svg).not.toMatch(/style="[^"]*transform/)
    expect(svg).toMatch(/<g transform="[^"]*matrix\(/)
    // em 尺寸換成 px
    expect(svg).toMatch(/<svg[^>]* width="21"/)
    expect(svg).toMatch(/<svg[^>]* height="20"/)
  })

  it('輪播三張都在 raw 樹，頁面背景可解析', () => {
    const carousel = byId('carousel')!
    const slides = walk(carousel).filter(n => n.classList.includes('slide'))
    expect(slides).toHaveLength(3)
    expect(carousel.style.overflow).toBe('hidden')
    expect(carousel.style['overflow-x']).toBe('hidden')
    expect(parseColor(result.pageBackground)).not.toBeNull()
  })

  it('style 只收白名單屬性（kebab-case）', () => {
    const card = nodes.find(n => n.classList.includes('card'))!
    expect(card.style['border-top-left-radius']).toBe('12px')
    expect(card.style['box-shadow']).toContain('rgba(0, 0, 0, 0.08)')
    expect(card.style['transition-duration']).toBeUndefined()
    const grid = nodes.find(n => n.classList.includes('cards'))!
    expect(grid.style.display).toBe('grid')
    expect(grid.style['grid-template-columns']).toMatch(/px .*px .*px/)
  })

  it('rect 為頁面座標、字型有收集', () => {
    expect(result.root.rect.width).toBe(1440)
    expect(result.pageHeight).toBeGreaterThan(1500)
    expect(result.fonts.length).toBeGreaterThan(0)
    expect(result.fonts.every(f => f.source === 'system')).toBe(true)
  })

  it('餵給 toDrawDoc 不丟例外且有子節點', () => {
    const doc: CaptureDoc = {
      schemaVersion: 1, url: `${base}/basic.html`, capturedAt: new Date().toISOString(),
      viewports: {
        desktop: {
          viewport: 'desktop', width: 1440, pageHeight: result.pageHeight, pageBackground: result.pageBackground,
          fonts: result.fonts, root: result.root, ok: true,
        },
      },
      images: {},
    }
    const draw = toDrawDoc(doc)
    expect(draw.pages[0]!.root.children.length).toBeGreaterThan(0)
  })
})

describe('extractInPage（390 寬）', () => {
  it('root 寬度 = 390', async () => {
    const { result } = await capture(390, 'mobile')
    expect(result.root.rect.width).toBe(390)
  }, TIMEOUT)
})

describe('extractInPage（拆字標題 splittext.html）', () => {
  let nodes: RawNode[]
  const byId = (id: string) => nodes.find(n => n.elId === id)

  beforeAll(async () => {
    const { result } = await capture(1440, 'desktop', 'splittext.html')
    nodes = walk(result.root)
  }, TIMEOUT)

  it('GSAP SplitText（inline-block 的字與字元、帶 transform）合併成一個 text', () => {
    const h = byId('gsap')!
    expect(h.text?.characters).toBe('Hello split world')
    expect(h.children).toHaveLength(0)
    expect(h.text!.runs).toHaveLength(1)   // 同樣式的相鄰 run 合併
    expect(h.text!.runs[0]!.end).toBe(h.text!.characters.length)
  })

  it('逐行 flex + 逐字 block 的拆字標題合併成一個 text，行之間換行', () => {
    const h = byId('lines')!
    expect(h.text?.characters).toBe('威脅，情資\n領航者 AB')
    expect(h.children).toHaveLength(0)
    expect(h.text!.runs.length).toBeGreaterThanOrEqual(1)
    expect(h.text!.runs[h.text!.runs.length - 1]!.end).toBe(h.text!.characters.length)
  })

  it('多字的 block 連結、overflow 裁切的數字滾輪不合併', () => {
    const nav = byId('nav')!
    expect(nav.text).toBeUndefined()
    expect(nav.children.map(c => c.text?.characters)).toEqual(['首頁', '關於'])
    const counter = byId('counter')!
    expect(counter.text).toBeUndefined()
    expect(counter.children).toHaveLength(2)
    expect(walk(counter).filter(n => n.text?.characters.includes('\n'))).toEqual([])
  })

  it('裁切容器裡位移的數字欄（.digit > .column > span×10）不合併', () => {
    const ticker = byId('ticker')!
    expect(ticker.text).toBeUndefined()
    const merged = walk(ticker).filter(n => n.text && Array.from(n.text.characters.replace(/\s/g, '')).length > 1)
    expect(merged).toEqual([])
    expect(walk(ticker).filter(n => n.text).length).toBe(10)
  })

  it('用 gap 拉開的單字元連結列不合併', () => {
    const pager = byId('pager')!
    expect(pager.text).toBeUndefined()
    expect(walk(pager).filter(n => n.text).map(n => n.text!.characters)).toEqual(['1', '2', '3'])
  })
})

describe('freezeAnimationsInPage', () => {
  it('停掉 requestAnimationFrame 迴圈（WebGL 動畫會吃光 sidecar 的 CPU）', async () => {
    const page = await browser.newPage()
    try {
      await page.goto(`${base}/basic.html`, { waitUntil: 'networkidle0' })
      await page.evaluate(() => {
        const w = window as unknown as { __ticks: number }
        w.__ticks = 0
        const tick = () => { w.__ticks++; requestAnimationFrame(tick) }
        requestAnimationFrame(tick)
      })
      await new Promise(r => setTimeout(r, 200))
      expect(await page.evaluate(() => (window as unknown as { __ticks: number }).__ticks)).toBeGreaterThan(0)
      await page.evaluate(freezeAnimationsInPage)
      await new Promise(r => setTimeout(r, 100))
      const before = await page.evaluate(() => (window as unknown as { __ticks: number }).__ticks)
      await new Promise(r => setTimeout(r, 300))
      expect(await page.evaluate(() => (window as unknown as { __ticks: number }).__ticks)).toBe(before)
    } finally {
      await page.close()
    }
  })
})

const SAMPLE = process.env.H2F_SAMPLE
describe('擷取資料大小（H2F_SAMPLE）', () => {
  it.skipIf(!SAMPLE)('Les 的樣本擷取結果不含 base64 且小於原檔 40%', async () => {
    const page = await browser.newPage()
    try {
      await page.setViewport({ width: 1440, height: 900 })
      await page.goto('file://' + SAMPLE, { waitUntil: 'networkidle0' })
      const result = await page.evaluate(extractInPage, { viewport: 'desktop' as ViewportKey })
      const size = (await readFile(SAMPLE!)).length
      const json = JSON.stringify(result.root)
      expect(json).not.toContain('base64,')
      expect(json.length).toBeLessThan(size * 0.4)
    } finally {
      await page.close()
    }
  }, TIMEOUT)

  it.skipIf(!SAMPLE)('樣本的樣式 token：顏色 ≤ 32、文字樣式 ≤ 12、每個 SOLID / run 都有 token', async () => {
    const page = await browser.newPage()
    try {
      await page.setViewport({ width: 360, height: 800, isMobile: true, deviceScaleFactor: 2 })
      await page.goto('file://' + SAMPLE, { waitUntil: 'networkidle0' })
      const result = await page.evaluate(extractInPage, { viewport: 'mobile' as ViewportKey })
      const doc: CaptureDoc = {
        schemaVersion: 1, url: 'file://' + SAMPLE, capturedAt: new Date().toISOString(),
        viewports: {
          mobile: {
            viewport: 'mobile', width: 360, pageHeight: result.pageHeight, pageBackground: result.pageBackground,
            fonts: result.fonts, root: result.root, ok: true,
          },
        },
        images: {},
      }
      const v2 = toDrawDocV2(doc, { styles: true, components: false })
      const tokens = v2.tokens!
      const missing: string[] = []
      const checkPaint = (p: DrawPaint, where: string) => {
        if (p.type === 'SOLID' && p.color.a > 0 && !p.colorToken) missing.push(`${where} SOLID ${JSON.stringify(p.color)}`)
      }
      const walk = (n: DrawNode) => {
        if (n.kind === 'frame') {
          n.fills.forEach(p => checkPaint(p, `${n.name} fill`))
          n.strokes.forEach(p => checkPaint(p, `${n.name} stroke`))
          n.children.forEach(walk)
        } else if (n.kind === 'text') {
          for (const r of n.runs) {
            if (!r.textStyle) missing.push(`${n.name} run ${r.start}-${r.end} 缺 textStyle`)
            if (!r.textStyle || r.paint?.type === 'SOLID' || !r.paint) {
              if (r.color.a > 0 && !r.colorToken && !r.paint) missing.push(`${n.name} run ${r.start}-${r.end} 缺 colorToken`)
            }
          }
        }
      }
      v2.pages.forEach(p => walk(p.root))
      console.info(`[H2F_SAMPLE styles] ${SAMPLE}\n colours(${tokens.colors.length}): ${tokens.colors.map(c => c.name).join(', ')}\n textStyles(${tokens.textStyles.length}): ${tokens.textStyles.map(t => t.name).join(', ')}`)
      expect(tokens.colors.length).toBeLessThanOrEqual(32)
      expect(tokens.textStyles.length).toBeLessThanOrEqual(12)
      expect(missing).toEqual([])
    } finally {
      await page.close()
    }
  }, TIMEOUT)

  it.skipIf(!SAMPLE)('樣本的元件：components ≤ 40，記下元件數 / 實例數 / notInstanced', async () => {
    const page = await browser.newPage()
    try {
      await page.setViewport({ width: 360, height: 800, isMobile: true, deviceScaleFactor: 2 })
      await page.goto('file://' + SAMPLE, { waitUntil: 'networkidle0' })
      const result = await page.evaluate(extractInPage, { viewport: 'mobile' as ViewportKey })
      const doc: CaptureDoc = {
        schemaVersion: 1, url: 'file://' + SAMPLE, capturedAt: new Date().toISOString(),
        viewports: {
          mobile: {
            viewport: 'mobile', width: 360, pageHeight: result.pageHeight, pageBackground: result.pageBackground,
            fonts: result.fonts, root: result.root, ok: true,
          },
        },
        images: {},
      }
      const v2 = toDrawDocV2(doc, { styles: true, components: true })
      let instances = 0
      const walk = (n: DrawNode) => {
        if (n.kind === 'instance') instances++
        else if (n.kind === 'frame') n.children.forEach(walk)
      }
      v2.pages.forEach(p => walk(p.root))
      const components = v2.components ?? []
      console.info(`[H2F_SAMPLE components] ${SAMPLE}\n components=${components.length} instances=${instances} notInstanced=${v2.notes?.notInstanced}\n names: ${components.map(c => c.name).join(', ')}`)
      expect(components.length).toBeLessThanOrEqual(40)
    } finally {
      await page.close()
    }
  }, TIMEOUT)
})

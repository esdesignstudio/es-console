import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer, { type Browser } from 'puppeteer'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RawNode } from '~~/layers/tools/shared/figma-capture/types'
import { captureViewport, OVERFLOW_IMAGE_KEY, resolveImages, UPLOAD_ORIGIN, type ViewportResult } from '~~/layers/tools/server/utils/figmaCapture/capture'
import { detectDesignWidth } from '~~/layers/tools/server/utils/figmaCapture/designWidth'
import type { HostLookup } from '~~/layers/tools/server/utils/figmaCapture/ssrf'

const FIXTURES = fileURLToPath(new URL('../fixtures/figma-capture/', import.meta.url))
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.js': 'text/javascript',
}
const TIMEOUT = 90_000
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const lookup: HostLookup = async (host) => {
  if (host === 'fixture.test') return ['93.184.216.34']
  if (host === 'blocked.test') return ['10.0.0.1']
  throw new Error('ENOTFOUND')
}
const privateLookup: HostLookup = async () => ['10.0.0.1']

let server: Server
let browser: Browser
let fixtureUrl = ''
let port = 0
const hits: string[] = []

beforeAll(async () => {
  server = createServer(async (req, res) => {
    hits.push(req.url ?? '')
    if ((req.url ?? '').startsWith('/hang')) return   // long-poll：永遠不回應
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
  port = (server.address() as AddressInfo).port
  fixtureUrl = `http://fixture.test:${port}/basic.html`
  browser = await puppeteer.launch({
    headless: true,
    args: ['--host-resolver-rules=MAP fixture.test 127.0.0.1, MAP blocked.test 127.0.0.1'],
  })
}, TIMEOUT)

afterAll(async () => {
  await browser?.close()
  server?.closeAllConnections()
  await new Promise<void>(r => (server ? server.close(() => r()) : r()))
})

function walk(n: RawNode, out: RawNode[] = []): RawNode[] {
  out.push(n)
  for (const c of n.children) walk(c, out)
  return out
}

describe('captureViewport（桌機）', () => {
  let res: Awaited<ReturnType<typeof captureViewport>>

  beforeAll(async () => {
    res = await captureViewport(browser, fixtureUrl, 'desktop', { lookup })
  }, TIMEOUT)

  it('成功擷取 1440 寬、整頁截圖是 PNG', () => {
    expect(res.capture.error).toBeUndefined()
    expect(res.capture.ok).toBe(true)
    expect(res.capture.width).toBe(1440)
    expect(res.capture.pageHeight).toBeGreaterThan(1500)
    expect(res.screenshot.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
  })

  it('motion 依 path 併入節點、@keyframes 存進 keyframes', () => {
    const nodes = walk(res.capture.root)
    const aos = nodes.find(n => n.elId === 'aos')!
    expect(aos.motion?.attrs['data-aos']).toBe('fade-up')
    expect(res.capture.keyframes?.spin).toContain('@keyframes spin')
  })

  it('iframe 以元素截圖取得 PNG', () => {
    const frame = walk(res.capture.root).find(n => n.elId === 'frame')!
    const key = frame.image!.imageId
    expect(key.startsWith('screenshot:')).toBe(true)
    expect(res.elementShots[key]!.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
  })

  it('canvas（2D 與 WebGL）以元素截圖取得 PNG', () => {
    for (const id of ['cv2d', 'cvgl']) {
      const cv = walk(res.capture.root).find(n => n.elId === id)!
      expect(cv, id).toBeTruthy()
      const key = cv.image?.imageId ?? ''
      expect(key.startsWith('screenshot:'), id).toBe(true)
      expect(res.elementShots[key]!.subarray(0, 8).equals(PNG_MAGIC), id).toBe(true)
    }
  })

  it('canvas 圖只含 canvas 本身（不含疊在上面的內容），WebGL 畫面也讀得到', async () => {
    const page = await browser.newPage()
    try {
      for (const id of ['cv2d', 'cvgl']) {
        const cv = walk(res.capture.root).find(n => n.elId === id)!
        const png = res.elementShots[cv.image!.imageId]!
        // cv2d 左側 40px 被藍色 div 蓋住；只取 canvas 內容的話，該處應是 canvas 的紅色
        const px = await page.evaluate(async (b64: string) => {
          const img = new Image()
          img.src = `data:image/png;base64,${b64}`
          await img.decode()
          const c = document.createElement('canvas')
          c.width = img.width; c.height = img.height
          const ctx = c.getContext('2d')!
          ctx.drawImage(img, 0, 0)
          return Array.from(ctx.getImageData(10, 10, 1, 1).data)
        }, png.toString('base64'))
        expect(px[0], id).toBeGreaterThan(200)   // 紅
        expect(px[2], id).toBeLessThan(120)      // 不是藍
        expect(px[3], id).toBeGreaterThan(200)   // 不透明（WebGL 沒保留畫面時會是全透明）
      }
    } finally {
      await page.close()
    }
  })

  it('被擋的子資源不影響擷取，下載後不在成功清單；臨時 key 全部換成 imageId', async () => {
    const blockedUrl = 'http://blocked.test/x.png'
    expect(Object.values(res.imageUrls)).toContain(blockedUrl)
    const dir = await mkdtemp(join(tmpdir(), 'figma-capture-'))
    try {
      const vr: ViewportResult = { viewport: 'desktop', ...res }
      const { images } = await resolveImages([vr], dir, { lookup, connectOverride: { host: '127.0.0.1' } })
      const assets = Object.values(images)
      const blocked = assets.find(a => a.url === blockedUrl)!
      expect(blocked.ok).toBe(false)
      expect(blocked.error).toBe('BLOCKED_URL')
      const card = assets.find(a => a.url === `http://fixture.test:${port}/images/card.png`)!
      expect(card.ok).toBe(true)

      const nodes = walk(res.capture.root)
      for (const n of nodes) {
        if (n.image) expect(images[n.image.imageId], n.path).toBeDefined()
        for (const b of n.backgroundImageIds ?? []) expect(images[b], n.path).toBeDefined()
      }
      const frame = nodes.find(n => n.elId === 'frame')!
      const shot = images[frame.image!.imageId]!
      expect(shot.ok).toBe(true)
      expect(shot.contentType).toBe('image/png')
      const saved = await readFile(join(dir, shot.imageId))
      expect(saved.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, TIMEOUT)
})

describe('captureViewport（手機與失敗）', () => {
  it('手機寬 390', async () => {
    const res = await captureViewport(browser, fixtureUrl, 'mobile', { lookup })
    expect(res.capture.ok).toBe(true)
    expect(res.capture.width).toBe(390)
    expect(res.capture.root.rect.width).toBe(390)
  }, TIMEOUT)

  it('主網址解析到私有 IP → BLOCKED_URL', async () => {
    const res = await captureViewport(browser, fixtureUrl, 'desktop', { lookup: privateLookup })
    expect(res.capture.ok).toBe(false)
    expect(res.capture.error).toBe('BLOCKED_URL')
    expect(res.screenshot.length).toBe(0)
  }, TIMEOUT)
})

describe('captureViewport（防護）', () => {
  it('無限捲動頁面在時限內完成，整頁截圖高度上限 15000', async () => {
    const started = Date.now()
    const res = await captureViewport(browser, `http://fixture.test:${port}/infinite.html`, 'desktop', { lookup })
    expect(res.capture.error).toBeUndefined()
    expect(res.capture.ok).toBe(true)
    expect(Date.now() - started).toBeLessThan(60_000)
    expect(res.capture.pageHeight).toBeGreaterThan(15_000)
    expect(res.screenshot.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    expect(res.screenshot.readUInt32BE(16)).toBe(1440)   // IHDR width
    expect(res.screenshot.readUInt32BE(20)).toBe(15_000) // IHDR height
  }, TIMEOUT)

  it('一直有 long-poll 連線（永遠不會 network idle）的頁面仍在時限內擷取成功', async () => {
    const started = Date.now()
    const res = await captureViewport(browser, `http://fixture.test:${port}/busy.html`, 'desktop', { lookup })
    expect(res.capture.error).toBeUndefined()
    expect(res.capture.ok).toBe(true)
    expect(Date.now() - started).toBeLessThan(40_000)
    const title = walk(res.capture.root).find(n => n.elId === 'title')
    expect(title?.text?.characters).toBe('永遠不會網路閒置')
  }, TIMEOUT)

  it('頁面內 WebSocket / RTCPeerConnection 無法建立、serviceWorker.register 被拒', async () => {
    // 127.0.0.1 才是 secure context（有 navigator.serviceWorker）；只在這個測試放行私有位址
    const prev = process.env.TOOLS_ALLOW_PRIVATE
    process.env.TOOLS_ALLOW_PRIVATE = '1'
    try {
      const res = await captureViewport(browser, `http://127.0.0.1:${port}/guards.html`, 'desktop')
      expect(res.capture.ok).toBe(true)
      const nodes = walk(res.capture.root)
      const text = (id: string) => nodes.find(n => n.elId === id)?.text?.characters
      expect(text('ws')).toBe('ws-blocked')
      expect(text('rtc')).toBe('rtc-blocked')
      expect(text('sw')).toBe('sw-blocked')
    } finally {
      if (prev === undefined) delete process.env.TOOLS_ALLOW_PRIVATE
      else process.env.TOOLS_ALLOW_PRIVATE = prev
    }
  }, TIMEOUT)
})

describe('captureViewport（上傳的 HTML）', () => {
  const fixture = (name: string) => readFile(join(FIXTURES, name), 'utf8')
  const uploadHost = new URL(UPLOAD_ORIGIN).hostname
  const spyLookup = () => vi.fn<HostLookup>(lookup)

  it('導覽到保留網址並回應上傳內容；寬度覆寫成 360；.invalid 從不查 DNS', async () => {
    const spy = spyLookup()
    const html = await fixture('upload-fixed360.html')
    const res = await captureViewport(browser, 'http://ignored.test/', 'mobile', { lookup: spy, html, width: 360 })
    expect(res.capture.error).toBeUndefined()
    expect(res.capture.ok).toBe(true)
    expect(res.capture.width).toBe(360)
    expect(res.capture.root.rect.width).toBe(360)
    expect(walk(res.capture.root).find(n => n.elId === 'title')?.text?.characters).toBe('固定 360 寬的稿')
    expect(spy.mock.calls.map(c => c[0])).not.toContain(uploadHost)
    expect(spy.mock.calls.map(c => c[0])).not.toContain('ignored.test')
  }, TIMEOUT)

  it('上傳頁裡的外部資源仍走 SSRF 檢查：私有位址的圖不在成功清單', async () => {
    const spy = spyLookup()
    const html = (await fixture('upload-fixed360.html')).replace('</h1>', '</h1><img id="ext" src="http://blocked.test/x.png" width="10" height="10">')
    const res = await captureViewport(browser, 'ignored', 'mobile', { lookup: spy, html, width: 360 })
    expect(res.capture.ok).toBe(true)
    expect(spy.mock.calls.map(c => c[0])).toContain('blocked.test')
    expect(spy.mock.calls.map(c => c[0])).not.toContain(uploadHost)
    const dir = await mkdtemp(join(tmpdir(), 'figma-capture-'))
    try {
      const { images } = await resolveImages([{ viewport: 'mobile', ...res }], dir, { lookup, connectOverride: { host: '127.0.0.1' } })
      const ok = Object.values(images).filter(a => a.ok).map(a => a.url)
      expect(ok.some(u => u.includes('blocked.test'))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, TIMEOUT)

  it('防護腳本在上傳頁面也生效（WebSocket 被擋）', async () => {
    const html = `<!doctype html><html><body><div id="out"></div><script>
      let name = 'ws-open'
      try { new WebSocket('wss://x.test') } catch (e) { name = 'ws-blocked' }
      const d = document.createElement('div'); d.dataset.name = name; d.textContent = 'x'
      document.getElementById('out').appendChild(d)
    </script></body></html>`
    const res = await captureViewport(browser, 'ignored', 'desktop', { lookup, html })
    expect(res.capture.ok).toBe(true)
    expect(res.capture.width).toBe(1440)
    const names = walk(res.capture.root).map(n => n.dataName)
    expect(names).toContain('ws-blocked')
    expect(names).not.toContain('ws-open')
  }, TIMEOUT)

  it('保留網址的其他路徑、其他 .invalid 網址一律 abort，不查 DNS', async () => {
    const html = `<!doctype html><html><body><img id="rel" src="other.png" width="10" height="10"><iframe id="fr" src="${UPLOAD_ORIGIN}/mobile.html"></iframe>
      <img src="http://upload.figma-capture.invalid./a.png" width="10" height="10"><img src="http://x.invalid:8080/b.png" width="10" height="10">
      <script>fetch('${UPLOAD_ORIGIN}/desktop.html').then(() => { document.body.dataset.leak = '1' }, () => {
        const d = document.createElement('div'); d.dataset.name = 'fetch-failed'; d.textContent = 'x'; document.body.appendChild(d)
      })</script></body></html>`
    const spy = spyLookup()
    const res = await captureViewport(browser, 'ignored', 'desktop', { lookup: spy, html })
    expect(res.capture.ok).toBe(true)
    expect(walk(res.capture.root).map(n => n.dataName)).toContain('fetch-failed')
    expect(spy.mock.calls.filter(c => /invalid/i.test(c[0]))).toEqual([])
  }, TIMEOUT)

  it('strict mode 的頁面程式覆寫被停用的 API 不會丟例外，防護仍有效', async () => {
    const html = `<!doctype html><html><body><form action="/x"></form><script type="module">
      const add = (name) => { const d = document.createElement('div'); d.dataset.name = name; d.textContent = 'x'; document.body.appendChild(d) }
      window.open = () => 1
      WebSocket = class {}
      RTCPeerConnection = class {}
      document.querySelector('form').submit = () => 1
      add('script-ok')
      add(window.open('http://popup.test/') === null ? 'open-null' : 'open-window')
      try { new WebSocket('wss://x.test'); add('ws-open') } catch (e) { add('ws-blocked') }
      try { new RTCPeerConnection(); add('rtc-open') } catch (e) { add('rtc-blocked') }
    </script></body></html>`
    const res = await captureViewport(browser, 'ignored', 'desktop', { lookup, html })
    expect(res.capture.ok).toBe(true)
    const names = walk(res.capture.root).map(n => n.dataName)
    expect(names).toEqual(expect.arrayContaining(['script-ok', 'open-null', 'ws-blocked', 'rtc-blocked']))
    expect(names).not.toContain('open-window')
    expect(names).not.toContain('ws-open')
    expect(names).not.toContain('rtc-open')
  }, TIMEOUT)

  it('彈出視窗（window.open、target=_blank）不會連出去，擷取照常', async () => {
    const spy = spyLookup()
    const base = `http://fixture.test:${port}`
    const html = `<!doctype html><html><body><a id="pop" href="${base}/popup-link" target="_blank">x</a>
      <a id="mod" href="${base}/popup-mod">x</a>
      <form id="f" action="${base}/popup-form" target="_blank"><button id="sb">x</button></form><script>
      const w = window.open('http://popup.test/x')
      const d = document.createElement('div'); d.dataset.name = w === null ? 'open-null' : 'open-window'; d.textContent = 'x'
      document.body.appendChild(d)
      window.open('${base}/popup-open')
      document.getElementById('pop').click()
      document.getElementById('mod').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true, metaKey: true }))
      document.getElementById('sb').click()
      document.getElementById('f').submit()
    </script></body></html>`
    const res = await captureViewport(browser, 'ignored', 'desktop', { lookup: spy, html })
    expect(res.capture.ok).toBe(true)
    expect(walk(res.capture.root).map(n => n.dataName)).toContain('open-null')
    await new Promise(r => setTimeout(r, 500))
    expect(hits.filter(h => h.startsWith('/popup-'))).toEqual([])
    expect(spy.mock.calls.map(c => c[0])).not.toContain('popup.test')
  }, TIMEOUT)
})

describe('detectDesignWidth', () => {
  const fixture = (name: string) => readFile(join(FIXTURES, name), 'utf8')
  const uploadHost = new URL(UPLOAD_ORIGIN).hostname
  // 共用本機瀏覽器（不釋放）；正式環境每次量測各自 withBrowser
  const connect = <T>(fn: (b: Browser) => Promise<T>) => fn(browser)
  const page = (css: string, body: string) => `<!doctype html><html><head><style>body{margin:0}${css}</style></head><body>${body}</body></html>`

  it('meta 360 → 360、固定 360 → 360、RWD → null；.invalid 從不查 DNS', async () => {
    const spy = vi.fn<HostLookup>(lookup)
    expect(await detectDesignWidth(await fixture('upload-meta360.html'), { lookup: spy, connect })).toBe(360)
    expect(await detectDesignWidth(await fixture('upload-fixed360.html'), { lookup: spy, connect })).toBe(360)
    expect(await detectDesignWidth(await fixture('upload-fluid.html'), { lookup: spy, connect })).toBeNull()
    expect(spy.mock.calls.map(c => c[0])).not.toContain(uploadHost)
  }, TIMEOUT)

  it('以 border-box 寬度判斷：360 + 左右 padding 20 → 400', async () => {
    const html = page('.page{width:360px;padding:0 20px;height:100px}', '<div class="page">x</div>')
    expect(await detectDesignWidth(html, { lookup, connect })).toBe(400)
  }, TIMEOUT)

  it('max-width 1200 置中的版面隨視窗縮放 → null', async () => {
    const html = page('.page{max-width:1200px;margin:0 auto;height:100px}', '<div class="page">x</div>')
    expect(await detectDesignWidth(html, { lookup, connect })).toBeNull()
  }, TIMEOUT)

  it('固定 1440 的桌機稿 → 1440', async () => {
    const html = page('.page{width:1440px;height:100px}', '<div class="page">x</div>')
    expect(await detectDesignWidth(html, { lookup, connect })).toBe(1440)
  }, TIMEOUT)

  it('第一個子元素是 inline 的 skip link → 量後面的固定外框', async () => {
    const html = page('.page{width:375px;height:100px}', '<a href="#main">跳到主要內容</a><div class="page" id="main">x</div>')
    expect(await detectDesignWidth(html, { lookup, connect })).toBe(375)
  }, TIMEOUT)
})

describe('captureViewport（數量上限）', () => {
  it('元素截圖每個 viewport 最多 50 張，其餘列入 skippedShots；頁內圖片網址最多 1500 個', async () => {
    const res = await captureViewport(browser, `http://fixture.test:${port}/many.html`, 'desktop', { lookup })
    expect(res.capture.error).toBeUndefined()
    expect(Object.keys(res.elementShots)).toHaveLength(50)
    expect(res.skippedShots).toHaveLength(5)
    expect(Object.keys(res.imageUrls)).toHaveLength(1500)
    const overflow = walk(res.capture.root).filter(n => n.backgroundImageIds?.includes(OVERFLOW_IMAGE_KEY))
    expect(overflow).toHaveLength(10)
  }, TIMEOUT)
})

describe('captureViewport（瀏覽器卡住）', () => {
  const never = () => new Promise<never>(() => {})

  it('createBrowserContext 15 秒沒回應 → TIMEOUT，並釋放瀏覽器連線', async () => {
    vi.useFakeTimers()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const disconnect = vi.fn(async () => {})
      const fake = { createBrowserContext: never, process: () => null, disconnect } as unknown as Browser
      const p = captureViewport(fake, 'http://fixture.test/', 'desktop', { lookup })
      await vi.advanceTimersByTimeAsync(15_000)
      const res = await p
      expect(res.capture.ok).toBe(false)
      expect(res.capture.error).toBe('TIMEOUT')
      expect(disconnect).toHaveBeenCalled()
    } finally {
      errSpy.mockRestore()
      vi.useRealTimers()
    }
  })

  it('context.close 10 秒沒回應不會卡住，並釋放瀏覽器連線', async () => {
    vi.useFakeTimers()
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const disconnect = vi.fn(async () => {})
      const context = { newPage: async () => { throw new Error('boom') }, close: never }
      const fake = { createBrowserContext: async () => context, process: () => null, disconnect } as unknown as Browser
      const p = captureViewport(fake, 'http://fixture.test/', 'desktop', { lookup })
      await vi.advanceTimersByTimeAsync(10_000)
      const res = await p
      expect(res.capture.ok).toBe(false)
      expect(res.capture.error).toBe('CAPTURE_FAILED')
      expect(disconnect).toHaveBeenCalled()
    } finally {
      errSpy.mockRestore()
      vi.useRealTimers()
    }
  })
})

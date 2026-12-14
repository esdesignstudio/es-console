process.env.TOOLS_ALLOW_PRIVATE = '1'
import type { ServerResponse } from 'node:http'
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { stubNitroGlobals } from '../figma-capture/nitroGlobals'
import { ToolError, buildMcpContext } from '../../layers/dcsn/server/utils/mcp/context'
import { buildMcpServer } from '../../layers/dcsn/server/utils/mcp/server'
import { encryptSecret } from '../../layers/dcsn/server/utils/secret'
import { dropDcsnSession, getDcsnSession } from '../../layers/dcsn/server/utils/session'
import { siteCredentials } from '../../layers/dcsn/server/utils/sites'
import { findUnsafeSvg, MAX_SVG_BYTES } from '../../layers/dcsn/server/utils/svgSafety'
import { createDrops, fetchPublicImage, fsDropFiles, listMyDrops, sniffMediaType, uploadToDcsn, type DropDeps } from '../../layers/dcsn/server/utils/media'
import { runDcsnCleanup } from '../../layers/dcsn/server/utils/cleanup'
import type { DcsnDeps } from '../../layers/dcsn/server/utils/deps'
import { startFakeDcsn, type FakeDcsn } from './fakeDcsn'
import { memCleanupStore, memDraftMarkRepo, memDropRepo, memOauthRepo, memSiteRepo, memSnapshotRepo } from './memRepo'

const KEY = 'k'.repeat(32)
const PW = 'pw-secret-9876'
const MB = 1024 * 1024
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake-png-body-秘密內容-XYZ')])
const HTML = Buffer.from('<!doctype html><html><body>hi</body></html>')
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>')

let fake: FakeDcsn
let dir: string
const repo = memSiteRepo()
let drops = memDropRepo()
let audit = vi.fn(async () => {})
const huge = { written: 0, closedEarly: false }

const serve = (type: string, body: Buffer) => ({ status: 200, raw: (rs: ServerResponse) => { rs.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length }); rs.end(body) } })

beforeAll(async () => {
  stubNitroGlobals({})
  dir = await mkdtemp(join(tmpdir(), 'dcsn-drops-'))
  files = fsDropFiles(dir)
  fake = await startFakeDcsn({
    users: { dev: { password: PW, role: 'developer' } },
    languages: { defaultLanguage: 'zh-TW', list: [{ label: '繁體中文', value: 'zh-TW' }, { label: 'English', value: 'en_US' }] },
    routes: {
      'GET /img/ok.png': () => serve('image/png', PNG),
      'GET /img/wide.png': () => serve('image/png; charset=binary', PNG),
      'GET /img/page.html': () => serve('text/html', HTML),
      'GET /img/liar.png': () => serve('image/png', HTML), // content-type 說是 PNG，內容其實是 HTML
      'GET /img/logo.svg': () => serve('image/svg+xml', SVG),
      'GET /img/evil.svg': () => serve('image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>')),
      'GET /img/r1': () => ({ status: 302, headers: { Location: '/img/r2' } }),
      'GET /img/r2': () => ({ status: 302, headers: { Location: '/img/ok.png' } }),
      'GET /img/loop': () => ({ status: 302, headers: { Location: '/img/loop' } }),
      'GET /img/to-internal': () => ({ status: 302, headers: { Location: 'http://metadata.invalid/latest' } }),
      'GET /img/big-length': () => ({ status: 200, raw: (rs: ServerResponse) => { rs.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': 30 * MB }); rs.end() } }),
      // 不給 Content-Length，一直寫；用戶端應該在 20MB 就中斷
      'GET /img/huge': () => ({
        status: 200,
        raw: (rs: ServerResponse) => new Promise<void>((resolve) => {
          rs.writeHead(200, { 'Content-Type': 'image/png' })
          const chunk = Buffer.alloc(MB, 1)
          const pump = () => {
            while (!rs.destroyed) {
              huge.written += MB
              if (huge.written > 60 * MB) { rs.end(); break }
              if (!rs.write(chunk)) { rs.once('drain', pump); return }
            }
          }
          rs.on('close', () => { huge.closedEarly = !rs.writableEnded; resolve() })
          pump()
        }),
      }),
      'GET /img/slow': () => ({
        status: 200,
        raw: (rs: ServerResponse) => new Promise<void>((resolve) => {
          rs.writeHead(200, { 'Content-Type': 'image/png' })
          const t = setInterval(() => rs.write('x'), 30)
          rs.on('close', () => { clearInterval(t); resolve() })
        }),
      }),
    },
  })
  await repo.insert({ key: 'site-a', name: '站 A', env: 'test', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(PW, KEY), enabledUntil: new Date(Date.now() + 3600_000), createdBy: { sub: 'u', name: 'U' } })
})
afterAll(async () => { await fake.close(); await rm(dir, { recursive: true, force: true }) })

let files: ReturnType<typeof fsDropFiles>
const depsFor = (sub = 'u1', name = 'PM 小明'): DcsnDeps & DropDeps =>
  ({ repo, key: KEY, ip: '1.2.3.4', actor: { sub, name }, audit, ensureAuditStore: async () => {}, marks: memDraftMarkRepo(), snapshots: memSnapshotRepo(), drops, files }) as unknown as DcsnDeps & DropDeps

beforeEach(async () => {
  for (const r of repo.rows) dropDcsnSession(r.id)
  drops = memDropRepo()
  audit = vi.fn(async () => {})
  fake.state.media = []
  fake.state.categories = []
  fake.calls.length = 0
  huge.written = 0
  huge.closedEarly = false
  for (const f of await readdir(dir)) await rm(join(dir, f), { force: true })
})

const url = (p: string) => `${fake.base}${p}`

describe('fetchPublicImage：SSRF 與上限', () => {
  it('抓得到 PNG：檔名取網址最後一段、content-type 取自回應', async () => {
    const r = await fetchPublicImage(url('/img/ok.png'))
    expect(r.contentType).toBe('image/png')
    expect(r.filename).toBe('ok.png')
    expect(r.data.equals(PNG)).toBe(true)
  })

  it('網址轉址到內網（含 .invalid 保留網域）→ BLOCKED_URL', async () => {
    await expect(fetchPublicImage(url('/img/to-internal'))).rejects.toMatchObject({ code: 'BLOCKED_URL' })
  })

  it('一開始就是內網位址（沒開 TOOLS_ALLOW_PRIVATE）→ BLOCKED_URL，而且沒有連線', async () => {
    process.env.TOOLS_ALLOW_PRIVATE = ''
    try {
      fake.calls.length = 0
      await expect(fetchPublicImage(url('/img/ok.png'))).rejects.toMatchObject({ code: 'BLOCKED_URL' })
      await expect(fetchPublicImage('http://169.254.169.254/latest/meta-data')).rejects.toMatchObject({ code: 'BLOCKED_URL' })
      await expect(fetchPublicImage('file:///etc/passwd')).rejects.toMatchObject({ code: 'BLOCKED_URL' })
      expect(fake.calls).toHaveLength(0)
    }
    finally { process.env.TOOLS_ALLOW_PRIVATE = '1' }
  })

  it('轉址最多 3 次：2 次可以，無限轉址會被擋', async () => {
    expect((await fetchPublicImage(url('/img/r1'))).filename).toBe('ok.png')
    await expect(fetchPublicImage(url('/img/loop'))).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' })
    expect(fake.calls.filter(c => c.path === '/img/loop')).toHaveLength(4) // 原網址 + 3 次轉址
  })

  it('超過 20MB → 邊收邊擋、中止連線（不是整個收完才檢查）', async () => {
    await expect(fetchPublicImage(url('/img/huge'))).rejects.toMatchObject({ code: 'TOO_LARGE' })
    await vi.waitFor(() => expect(huge.closedEarly).toBe(true))
    expect(huge.written).toBeLessThan(45 * MB)
  })

  it('標頭宣告的 Content-Length 超過 20MB → 直接拒絕', async () => {
    await expect(fetchPublicImage(url('/img/big-length'))).rejects.toMatchObject({ code: 'TOO_LARGE' })
  })

  it('content-type 是 text/html → 拒絕；說是 PNG 內容卻是 HTML 也拒絕', async () => {
    await expect(fetchPublicImage(url('/img/page.html'))).rejects.toMatchObject({ code: 'BAD_TYPE' })
    await expect(fetchPublicImage(url('/img/liar.png'))).rejects.toMatchObject({ code: 'BAD_TYPE' })
  })

  it('content-type 帶參數（image/png; charset）也接受；SVG 接受', async () => {
    expect((await fetchPublicImage(url('/img/wide.png'))).contentType).toBe('image/png')
    expect((await fetchPublicImage(url('/img/logo.svg'))).contentType).toBe('image/svg+xml')
  })

  it('整體逾時：慢慢滴資料也會被切斷', async () => {
    await expect(fetchPublicImage(url('/img/slow'), { timeoutMs: 300 })).rejects.toMatchObject({ code: 'TIMEOUT' })
  })

  it('檔名去掉不安全字元、沒副檔名時補上', async () => {
    const { sanitizeMediaFilename } = await import('../../layers/dcsn/server/utils/media')
    expect(sanitizeMediaFilename('..%2F..%2Fetc%2Fpasswd', 'image/png')).toBe('passwd.png')
    expect(sanitizeMediaFilename('a b"c\r\n.png', 'image/png')).toBe('a_b_c_.png')
    expect(sanitizeMediaFilename('', 'image/webp')).toBe('image.webp')
    expect(sanitizeMediaFilename('封面圖.JPG', 'image/jpeg')).toBe('封面圖.JPG')
  })
})

describe('sniffMediaType', () => {
  it('看內容不看副檔名', () => {
    expect(sniffMediaType(PNG)).toBe('image/png')
    expect(sniffMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg')
    expect(sniffMediaType(Buffer.from('GIF89a....'))).toBe('image/gif')
    expect(sniffMediaType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]))).toBe('image/webp')
    expect(sniffMediaType(Buffer.from('%PDF-1.7\n'))).toBe('application/pdf')
    expect(sniffMediaType(SVG)).toBe('image/svg+xml')
    expect(sniffMediaType(HTML)).toBeNull()
    expect(sniffMediaType(Buffer.from('<html><svg></svg></html>'))).toBeNull()
  })
})

describe('SVG 安全檢查（白名單解析）', () => {
  const NS = 'xmlns="http://www.w3.org/2000/svg"'
  const XL = 'xmlns:xlink="http://www.w3.org/1999/xlink"'
  const svg = (inner: string, attrs = '') => Buffer.from(`<?xml version="1.0"?><svg ${NS} ${XL}${attrs}>${inner}</svg>`)
  const bad = (doc: Buffer | string, re: RegExp) => {
    const r = findUnsafeSvg(Buffer.isBuffer(doc) ? doc : Buffer.from(doc))
    expect(r, String(doc)).not.toBeNull()
    expect(r, String(doc)).toMatch(re)
  }

  // 真實常見的正常 SVG（照 Figma、Illustrator、Inkscape 匯出的寫法），都要能通過
  const FIGMA = `<svg width="120" height="40" viewBox="0 0 120 40" fill="none" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
<g clip-path="url(#clip0_12_34)">
<rect width="120" height="40" rx="8" fill="url(#paint0_linear_12_34)"/>
<path fill-rule="evenodd" clip-rule="evenodd" d="M10 10H30V30H10Z" fill="white" fill-opacity="0.8"/>
<rect x="40" y="8" width="24" height="24" fill="url(#pattern0)"/>
</g>
<defs>
<pattern id="pattern0" patternContentUnits="objectBoundingBox" width="1" height="1">
<use xlink:href="#image0_12_34" transform="scale(0.01)"/>
</pattern>
<filter id="filter0_d" x="0" y="0" width="120" height="44" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
<feFlood flood-opacity="0" result="BackgroundImageFix"/>
<feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/>
<feOffset dy="4"/><feGaussianBlur stdDeviation="2"/>
<feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow"/>
</filter>
<linearGradient id="paint0_linear_12_34" x1="0" y1="0" x2="120" y2="40" gradientUnits="userSpaceOnUse">
<stop stop-color="#16A34A"/><stop offset="1" stop-color="#15803D"/>
</linearGradient>
<clipPath id="clip0_12_34"><rect width="120" height="40" fill="white"/></clipPath>
<image id="image0_12_34" width="100" height="100" xlink:href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="/>
</defs>
</svg>`
  const ILLUSTRATOR = `<?xml version="1.0" encoding="UTF-8"?>
<svg id="Layer_1" data-name="Layer 1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 60">
  <defs>
    <style>
      .cls-1 { fill: #1d1d1b; }
      .cls-2 { fill: url(#linear-gradient); font-family: NotoSansTC-Bold, 'Noto Sans TC'; }
    </style>
    <linearGradient id="linear-gradient" x1="0" y1="30" x2="200" y2="30" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#e60012"/><stop offset="1" stop-color="#f39800"/>
    </linearGradient>
  </defs>
  <title>logo</title>
  <polygon class="cls-1" points="0 0 20 0 10 20 0 0"/>
  <text class="cls-2" transform="translate(30 40)"><tspan x="0" y="0">ES Design</tspan></text>
</svg>`
  const INKSCAPE = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!-- Created with Inkscape (http://www.inkscape.org/) -->
<svg width="210mm" height="297mm" viewBox="0 0 210 297" version="1.1" id="svg1"
   inkscape:version="1.3 (0e150ed6c4, 2023-07-21)" sodipodi:docname="drawing.svg"
   xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
   xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
   xmlns="http://www.w3.org/2000/svg" xmlns:svg="http://www.w3.org/2000/svg"
   xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:cc="http://creativecommons.org/ns#" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <sodipodi:namedview id="namedview1" pagecolor="#ffffff" inkscape:zoom="0.7"><inkscape:page x="0" y="0" width="210" height="297" id="page2"/></sodipodi:namedview>
  <metadata id="metadata1"><rdf:RDF><cc:Work rdf:about=""><dc:format>image/svg+xml</dc:format><dc:title>logo</dc:title></cc:Work></rdf:RDF></metadata>
  <defs id="defs1"><mask id="m1" maskUnits="userSpaceOnUse"><circle cx="50" cy="50" r="40" style="fill:#ffffff"/></mask><symbol id="s1"><path d="M0 0L10 10"/></symbol></defs>
  <g inkscape:label="Layer 1" inkscape:groupmode="layer" id="layer1">
    <svg:ellipse style="fill:#ff0000;stroke:#000000;stroke-width:0.26;filter:url(#f)" id="path1" cx="105" cy="148" rx="50" ry="30" sodipodi:type="arc"/>
    <use href="#s1" x="5"/><path d="M1 1" mask="url(#m1)" sodipodi:nodetypes="cc"/>
  </g>
</svg>`
  it('Figma、Illustrator、Inkscape 風格的一般 SVG 都通過（漸層、clipPath、pattern+內嵌 PNG、use#id、濾鏡、<style>、metadata、編輯器命名空間）', () => {
    expect(findUnsafeSvg(SVG)).toBeNull()
    expect(findUnsafeSvg(Buffer.from(FIGMA))).toBeNull()
    expect(findUnsafeSvg(Buffer.from(ILLUSTRATOR))).toBeNull()
    expect(findUnsafeSvg(Buffer.from('﻿' + ILLUSTRATOR))).toBeNull()
    expect(findUnsafeSvg(Buffer.from(INKSCAPE))).toBeNull()
  })
  it('script：任何寫法都擋（大小寫、svg: 前綴、非 ASCII 前綴 <é:script>、XHTML 命名空間）', () => {
    bad(svg('<script>alert(1)</script>'), /<script>/)
    bad(svg('<SCRIPT>alert(1)</SCRIPT>'), /SCRIPT/)
    bad(svg('<svg:script xmlns:svg="http://www.w3.org/2000/svg">alert(1)</svg:script>'), /<svg:script>/)
    bad(svg('<é:script xmlns:é="http://www.w3.org/2000/svg">alert(1)</é:script>'), /<é:script>/)
    bad(svg('<h:script xmlns:h="http://www.w3.org/1999/xhtml">alert(1)</h:script>'), /h:script.*xhtml/)
    bad(svg('<script><![CDATA[alert(1)]]></script>'), /<script>/)
    bad(svg('< script>x</script>'), /不是合法的 XML/)
  })
  it('foreignObject、iframe srcdoc、XHTML／MathML 命名空間、非 SVG 根元素都擋', () => {
    bad(svg('<foreignObject><div>x</div></foreignObject>'), /foreignObject/)
    bad(svg('<é:foreignObject xmlns:é="http://www.w3.org/2000/svg"/>'), /foreignObject/)
    bad(svg('<iframe xmlns="http://www.w3.org/1999/xhtml" srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"/>'), /<iframe>.*xhtml/)
    bad(svg('<div xmlns="http://www.w3.org/1999/xhtml"/>'), /<div>/)
    bad(svg('<math xmlns="http://www.w3.org/1998/Math/MathML"/>'), /<math>/)
    bad(svg('<x:foo xmlns:x="urn:unknown"/>'), /x:foo/)
    bad('<html xmlns="http://www.w3.org/1999/xhtml"><svg xmlns="http://www.w3.org/2000/svg"/></html>', /根元素/)
    bad('<svg><rect/></svg>', /根元素/) // 沒宣告 SVG 命名空間
  })
  it('動畫元素（可以把 href 改成 javascript:）、a、feImage 都擋', () => {
    bad(svg('<animate attributeName="href" values="javascript:alert(1)"/>'), /<animate>/)
    bad(svg('<set attributeName="xlink:href" to="javascript:alert(1)"/>'), /<set>/)
    bad(svg('<set attributeName="onmouseover" to="alert(1)"/>'), /<set>/)
    bad(svg('<animateTransform attributeName="transform" type="rotate"/>'), /animateTransform/)
    bad(svg('<a href="#x"><rect/></a>'), /<a>/)
    bad(svg('<filter><feImage href="#x"/></filter>'), /feImage/)
  })
  it('on* 事件屬性：大小寫、屬性前換行或 tab、等號旁空白、任何元素', () => {
    bad(svg('', ' onload="alert(1)"'), /onload.*事件/)
    bad(svg('', ' ONLOAD="alert(1)"'), /ONLOAD/)
    bad(svg('', '\nonload="alert(1)"'), /onload/)
    bad(svg('', '\tonLoad = "alert(1)"'), /onLoad/)
    bad(svg('<rect width="1" height="1" onclick="x()"/>'), /<rect> 的 onclick/)
    bad(svg("<image href=\"#a\" onerror='x()'/>"), /onerror/)
    bad(svg('<rect svg:onclick="x()" xmlns:svg="http://www.w3.org/2000/svg"/>'), /onclick/)
  })
  it('href／xlink:href 只能是同檔 #id：外部網址、javascript:（含實體編碼、夾空白）、data:image/svg+xml 都擋', () => {
    for (const v of ['https://evil.example/x.svg#a', 'javascript:alert(1)', '&#106;avascript:alert(1)', '&#x6A;&#x61;vascript&#58;alert(1)', ' java&#x0A;script:alert(1)', 'JavaScript:alert(1)', 'x.svg#a', '//evil/x'])
      bad(svg(`<use href="${v}"/>`), /href/)
    bad(svg('<use xlink:href="https://evil.example/s.svg#a"/>'), /xlink:href/)
    bad(svg('<use foo:href="javascript:alert(1)" xmlns:foo="http://www.w3.org/1999/xlink"/>'), /foo:href/) // 用別的前綴綁 xlink
    bad(svg('<image href="data:image/svg+xml;base64,PHN2Zz4="/>'), /image/)
    bad(svg('<image href="https://evil.example/a.png"/>'), /image/)
    bad(svg('<rect href="data:image/png;base64,AAAA"/>'), /rect/) // data URI 只有 <image> 可以
    expect(findUnsafeSvg(svg('<image href="data:image/jpeg;base64,/9j/4AAQ"/>'))).toBeNull()
  })
  it('style 屬性與 <style>：url() 指向外部、@import、expression、javascript:、CSS 跳脫都擋', () => {
    bad(svg('<rect style="fill:url(https://evil.example/a.svg#p)"/>'), /style.*url\(\)/)
    bad(svg('<rect fill="url(http://evil.example/p.svg#a)"/>'), /fill.*url\(\)/)
    bad(svg('<rect style="background:url(&quot;//evil/x&quot;)"/>'), /url\(\)/)
    bad(svg('<style>@import url(#a);</style>'), /@import/)
    bad(svg('<style>rect { fill: url("https://evil.example/x") }</style>'), /<style>.*url\(\)/)
    bad(svg('<style><![CDATA[ rect { background: url(//evil) } ]]></style>'), /url\(\)/)
    bad(svg('<rect style="width:expression(alert(1))"/>'), /expression/)
    bad(svg('<rect style="x:javascript:alert(1)"/>'), /javascript/)
    bad(svg('<rect style="fill:u\\72l(https://evil)"/>'), /url\(\)/)
    bad(svg('<rect style="fill:url(https://evil"/>'), /url\(\)/)
    expect(findUnsafeSvg(svg('<rect style="fill:url(#g);clip-path:url( \'#c\' )"/>'))).toBeNull()
  })
  it('CSS 跳脫：呈現屬性與 style 先解跳脫再檢查（\hex、\字元、\換行）；原文沒有 url( 也一樣', () => {
    bad(svg('<rect fill="\\75 rl(https://evil/a)"/>'), /fill.*url\(\)/)
    bad(svg('<rect fill="\\000075rl(https://evil/a)"/>'), /url\(\)/)
    bad(svg('<rect stroke="u\\r\\l(//evil)"/>'), /url\(\)/)
    bad(svg('<rect style="fill:\\75\\72\\6c(https://evil)"/>'), /url\(\)/)
    bad(svg('<rect style="x:\\6a avascript:1"/>'), /javascript/)
    bad(svg('<style>@\\69mport "https://evil/a.css";</style>'), /@import/)
    bad(svg('<rect style="fill:url(\\27 https://evil\\27 )"/>'), /url\(\)/)
    expect(findUnsafeSvg(svg('<rect fill="url(#g)" style="font-family:\\5FAE\\8EDF\\6B63\\9ED1\\9AD4"/>'))).toBeNull() // 中文字型名用跳脫
    expect(findUnsafeSvg(svg('<g data-name="Expression 圖層 javascript"/>', ' id="behavior"'))).toBeNull() // 識別類屬性不當 CSS
  })
  it('<style> 以整個元素的文字檢查；<style> 裡面不能有元素（巢狀 <style/> 清不掉外層內容）', () => {
    bad(svg('<style>@import url(https://evil/a.css);<style/></style>'), /<style> 裡面不能有元素/)
    bad(svg('<style>rect{fill:url(<![CDATA[https://evil]]>)}</style>'), /url\(\)/) // 文字與 CDATA 分段也一起檢查
    bad(svg('<style>rect{fill:url(#a)}<!-- x --> g{fill:url(https://evil)}</style>'), /url\(\)/)
    expect(findUnsafeSvg(svg('<style/>'))).toBeNull()
  })
  it('DoS 防護：大小、深度、元素數上限，病態 CSS 都在 1 秒內處理完', () => {
    const timed = (doc: string | Buffer) => {
      const t = performance.now()
      const r = findUnsafeSvg(Buffer.isBuffer(doc) ? doc : Buffer.from(doc))
      const ms = performance.now() - t
      expect(ms, `${ms.toFixed(0)}ms`).toBeLessThan(1000)
      return r
    }
    const open = `<svg ${NS}>`
    // style 屬性重複 url( 約 128KB（審查實測原本要 10.7 秒）
    expect(timed(`${open}<rect style="${'url('.repeat(32000)}"/></svg>`)).toMatch(/url\(\)/)
    expect(timed(`${open}<rect style="${'url(\''.repeat(32000)}"/></svg>`)).toMatch(/url\(\)/)
    expect(timed(`${open}<rect fill="${'url( '.repeat(32000)}"/></svg>`)).toMatch(/url\(\)/)
    // <style> 版本（原本超過 2 分鐘）
    expect(timed(`${open}<style>${'url('.repeat(32000)}</style></svg>`)).toMatch(/url\(\)/)
    expect(timed(`${open}<style>${'url(#a) '.repeat(200000)}</style></svg>`)).toBeNull() // 1.6MB 合法 url 線性通過
    expect(timed(`${open}<style>${'\\75 '.repeat(100000)}</style></svg>`)).toBeNull()
    // <g> 巢狀 20000 層（原本 1.18 秒）與 200000 層（原本超過 110 秒）
    expect(timed(open + '<g>'.repeat(20000) + '</g>'.repeat(20000) + '</svg>')).toMatch(/巢狀超過 256 層/)
    expect(timed(open + '<g>'.repeat(200000) + '</g>'.repeat(200000) + '</svg>')).toMatch(/巢狀超過 256 層/)
    expect(timed(open + '<g>'.repeat(255) + '</g>'.repeat(255) + '</svg>')).toBeNull() // 剛好 256 層（含 svg）可以
    expect(timed(open + '<g/>'.repeat(60000) + '</svg>')).toMatch(/元素超過 50000 個/)
    // 5MB 上限在解析前檢查
    expect(MAX_SVG_BYTES).toBe(5 * 1024 * 1024)
    expect(timed(Buffer.concat([Buffer.from(open + '<path d="'), Buffer.alloc(MAX_SVG_BYTES, 0x31), Buffer.from('"/></svg>')]))).toMatch(/超過 5MB/)
    expect(timed(open + '<path d="' + 'M0 0L1 1'.repeat(500_000) + '"/></svg>')).toBeNull() // 約 4MB 的正常路徑
  })
  it('DOCTYPE／ENTITY、xml-stylesheet 等 processing instruction、非 UTF-8 編碼、不是合法 XML 都擋', () => {
    bad('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY j "javascript:">]><svg xmlns="http://www.w3.org/2000/svg"><use href="&j;x"/></svg>', /DOCTYPE/)
    bad('<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg"/>', /DOCTYPE/)
    bad('<?xml-stylesheet type="text/xsl" href="a.svg"?><svg xmlns="http://www.w3.org/2000/svg"/>', /xml-stylesheet/)
    bad(svg('<?foo bar?>'), /foo/)
    bad('<?xml version="1.0" encoding="ISO-8859-1"?><svg xmlns="http://www.w3.org/2000/svg"/>', /編碼/)
    bad(Buffer.concat([Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><title>'), Buffer.from([0xe9]), Buffer.from('</title></svg>')]), /UTF-8/)
    bad(svg('<rect>'), /不是合法的 XML/)
    bad(svg('<x:rect/>'), /不是合法的 XML/) // 未宣告的前綴
    bad(svg('<rect/onmouseover="x()"/>'), /不是合法的 XML/)
  })
  it('不在允許清單的屬性與 xml／xlink 命名空間的其他屬性都擋；其他命名空間的屬性忽略', () => {
    bad(svg('<rect cursor="url(https://evil/c.cur)"/>'), /cursor/)
    bad(svg('<rect xlink:actuate="onLoad"/>'), /xlink:actuate/)
    bad(svg('<rect xml:base="https://evil/"/>'), /xml:base/)
    expect(findUnsafeSvg(svg('<rect data-name="底圖" aria-hidden="true" foo:bar="javascript:x" xmlns:foo="urn:editor" xml:space="preserve"/>'))).toBeNull()
  })
  it('上傳區：含 script 的 SVG → 400，中文說明原因，不存檔', async () => {
    const bad = svg('<script>alert(1)</script>')
    const made: { statusCode: number, message: string }[] = []
    vi.stubGlobal('createError', (o: { statusCode: number, message: string }) => { made.push(o); return Object.assign(new Error(o.message), o) })
    try {
      const e = await createDrops(depsFor(), { sub: 'u1', name: 'PM 小明' }, [{ filename: 'logo.svg', data: bad }]).catch(x => x)
      expect(e).toMatchObject({ statusCode: 400 })
    } finally {
      stubNitroGlobals({})
    }
    expect(made[0]!.message).toContain('logo.svg')
    expect(made[0]!.message).toMatch(/<script>.*PNG/)
    expect(drops.rows).toHaveLength(0)
    expect(await readdir(dir)).toHaveLength(0)
    // 一般 SVG 可以
    expect(await createDrops(depsFor(), { sub: 'u1', name: 'PM 小明' }, [{ filename: 'ok.svg', data: SVG }])).toHaveLength(1)
  })
  it('從網址抓：含事件屬性的 SVG → UNSAFE_SVG，不上傳', async () => {
    await expect(fetchPublicImage(url('/img/evil.svg'))).rejects.toMatchObject({ code: 'UNSAFE_SVG' })
  })
  it('上傳到臘腸狗前最後再檢查一次（舊的上傳區檔案也擋）', async () => {
    const session = getDcsnSession(siteCredentials(repo.rows[0]!), KEY)
    const e = await uploadToDcsn(session, { filename: 'a.svg', contentType: 'image/svg+xml', data: svg('<foreignObject/>') }).catch(x => x)
    expect(e).toBeInstanceOf(ToolError)
    expect(e).toMatchObject({ code: 'UNSAFE_SVG' })
    expect(e.message).toContain('foreignObject')
    // 呼叫端把 contentType 標錯也一樣會檢查（uploadToDcsn 自己 sniff）
    const e2 = await uploadToDcsn(session, { filename: 'a.png', contentType: 'image/png', data: svg('<script>alert(1)</script>') }).catch(x => x)
    expect(e2).toMatchObject({ code: 'UNSAFE_SVG' })
    expect(fake.calls.filter(c => c.path === '/dcsn/media/upload')).toHaveLength(0)
  })
})

describe('上傳區', () => {
  const user = { sub: 'u1', name: 'PM 小明' }

  it('PNG 內容改名 .jpg 仍判斷為 image/png；檔案存在 dcsn-drops/<id>，檔名不當路徑；記 dcsn.media.drop 不含內容', async () => {
    const out = await createDrops(depsFor(), user, [{ filename: '../../evil.jpg', data: PNG }])
    expect(out).toHaveLength(1)
    expect(out[0]!.code).toMatch(/^[A-HJKMNP-Z2-9]{6}$/)
    expect(out[0]!.filename).toBe('evil.png')
    const row = drops.rows[0]!
    expect(row.contentType).toBe('image/png')
    expect(row.path).toMatch(/^uploads\/dcsn-drops\/[0-9a-f-]{36}$/)
    expect(row.path).not.toContain('evil')
    expect(await readdir(dir)).toEqual([row.path.split('/').pop()])
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(6.9 * 86_400_000)
    expect(row.expiresAt.getTime() - Date.now()).toBeLessThan(7.1 * 86_400_000)
    expect(audit).toHaveBeenCalledOnce()
    const a = (audit.mock.calls[0] as unknown as [Record<string, unknown>])[0]
    expect(a).toMatchObject({ action: 'dcsn.media.drop', result: 'ok', module: 'dcsn', actor: user })
    expect(JSON.stringify(a)).not.toContain('秘密內容')
  })

  it('HTML 內容 → 400（就算副檔名是 .png）；一個壞檔整批不存', async () => {
    await expect(createDrops(depsFor(), user, [{ filename: 'a.png', data: PNG }, { filename: 'x.png', data: HTML }])).rejects.toMatchObject({ statusCode: 400 })
    expect(drops.rows).toHaveLength(0)
    expect(await readdir(dir)).toHaveLength(0)
  })

  it('單檔超過 20MB、超過 10 個檔、沒有檔案 → 400', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(20 * MB)])
    await expect(createDrops(depsFor(), user, [{ filename: 'big.png', data: big }])).rejects.toMatchObject({ statusCode: 400 })
    const eleven = Array.from({ length: 11 }, (_, i) => ({ filename: `${i}.png`, data: PNG }))
    await expect(createDrops(depsFor(), user, eleven)).rejects.toMatchObject({ statusCode: 400 })
    await expect(createDrops(depsFor(), user, [])).rejects.toMatchObject({ statusCode: 400 })
    expect(drops.rows).toHaveLength(0)
  })

  it('代碼撞號會重試；一直撞就失敗並清掉檔案', async () => {
    drops = memDropRepo({ collide: 2 })
    const out = await createDrops(depsFor(), user, [{ filename: 'a.png', data: PNG }])
    expect(out).toHaveLength(1)
    expect(drops.attempts).toBe(3)
    drops = memDropRepo({ collide: 99 })
    await expect(createDrops(depsFor(), user, [{ filename: 'b.png', data: PNG }])).rejects.toMatchObject({ statusCode: 500 })
    expect(await readdir(dir)).toHaveLength(1) // 只剩前一個成功的
  })

  it('只列出自己、還沒過期的', async () => {
    await createDrops(depsFor(), user, [{ filename: 'mine.png', data: PNG }])
    await createDrops(depsFor('u2', '別人'), { sub: 'u2', name: '別人' }, [{ filename: 'theirs.png', data: PNG }])
    drops.rows[0]!.expiresAt = new Date(Date.now() - 1000)
    await createDrops(depsFor(), user, [{ filename: 'fresh.png', data: PNG }])
    const mine = await listMyDrops(depsFor(), 'u1', new Date())
    expect(mine.map(m => m.filename)).toEqual(['fresh.png'])
    expect(Object.keys(mine[0]!).sort()).toEqual(['code', 'contentType', 'createdAt', 'expiresAt', 'filename', 'size', 'uploadedTo'])
  })
})

describe('上傳到臘腸狗', () => {
  it('multipart 欄位名是 file，filename 與 content-type 帶過去；回完整 media 物件', async () => {
    const session = getDcsnSession(siteCredentials(repo.rows[0]!), KEY)
    const m = await uploadToDcsn(session, { filename: 'cover.png', contentType: 'image/png', data: PNG })
    const call = fake.calls.find(c => c.path === '/dcsn/media/upload')!
    expect(call.method).toBe('POST')
    expect(call.body).toMatchObject({ field: 'file', filename: 'cover.png', fileContentType: 'image/png' })
    expect(m).toMatchObject({ _id: 'media-1', ext: 'png' })
    expect(Object.keys(m).sort()).toEqual(['_id', 'alt', 'dimensions', 'ext', 'name', 'path', 'size', 'thumbnail_path', 'upload_time', 'upload_user'])
  })

  it('後台回的不是 media 物件 → 丟錯', async () => {
    fake.state.media = []
    const bad = { call: async () => ({ status: 200, json: { ok: true }, text: '' }) } as never
    await expect(uploadToDcsn(bad, { filename: 'a.png', contentType: 'image/png', data: PNG })).rejects.toMatchObject({ name: 'ToolError' })
  })
})

describe('MCP 工具：媒體與分類節點', () => {
  let client: Client
  async function connect(sub = 'u1', name = 'PM 小明'): Promise<void> {
    const server = buildMcpServer(buildMcpContext(depsFor(sub, name), { sub, name }))
    const [a, b] = InMemoryTransport.createLinkedPair()
    client = new Client({ name: 't', version: '1' })
    await Promise.all([server.connect(a), client.connect(b)])
  }
  beforeEach(() => connect())
  afterEach(() => client.close())
  const call = (name: string, args: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }) as Promise<{ isError?: boolean, content: { type: string, text: string }[] }>
  const json = (r: Awaited<ReturnType<typeof call>>) => JSON.parse(r.content[0]!.text)
  const auditCalls = () => audit.mock.calls.map(c => (c as unknown as [Record<string, unknown>])[0])

  it('註冊四個寫入工具，都不是唯讀；說明是中文', async () => {
    const { tools } = await client.listTools()
    const by = Object.fromEntries(tools.map(t => [t.name, t]))
    for (const n of ['upload_media_from_url', 'upload_dropped_media', 'upload_recent_drops', 'create_category_node']) {
      expect(by[n]).toBeTruthy()
      expect(by[n]!.annotations?.readOnlyHint).toBe(false)
      expect(by[n]!.description).toMatch(/[一-鿿]/)
    }
    expect(by.upload_media_from_url!.annotations?.openWorldHint).toBe(true)
  })

  it('upload_media_from_url：抓圖 → 上傳 → 回完整 media 物件、帶 alt；記 dcsn.media.upload 不含內容', async () => {
    const r = await call('upload_media_from_url', { site: 'site-a', url: url('/img/ok.png'), alt: '封面' })
    expect(r.isError).toBeFalsy()
    expect(json(r)).toMatchObject({ _id: 'media-1', alt: '封面', ext: 'png' })
    expect(fake.calls.find(c => c.path === '/dcsn/media/upload')!.body).toMatchObject({ field: 'file', filename: 'ok.png' })
    expect(auditCalls()).toHaveLength(1)
    expect(auditCalls()[0]).toMatchObject({ action: 'dcsn.media.upload', result: 'ok', actor: { sub: 'u1' } })
    expect(JSON.stringify(auditCalls())).not.toContain('秘密內容')
  })

  it('upload_media_from_url：站台沒打開 / 網址被擋 → 錯誤、不上傳；被擋的有記 error', async () => {
    const closed = await repo.insert({ key: 'closed', name: '關著', env: 'prod', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(PW, KEY), enabledUntil: null, createdBy: { sub: 'u', name: 'U' } })
    const r1 = await call('upload_media_from_url', { site: 'closed', url: url('/img/ok.png') })
    expect(r1.isError).toBe(true)
    const r2 = await call('upload_media_from_url', { site: 'site-a', url: url('/img/to-internal') })
    expect(r2.isError).toBe(true)
    expect(r2.content[0]!.text).toContain('公開')
    expect(fake.calls.filter(c => c.path === '/dcsn/media/upload')).toHaveLength(0)
    expect(auditCalls().at(-1)).toMatchObject({ action: 'dcsn.media.upload', result: 'error', errorCode: 'BLOCKED_URL' })
    repo.rows.splice(repo.rows.findIndex(x => x.id === closed.id), 1)
  })

  it('upload_dropped_media：用自己的代碼上傳；別人的、不存在的、過期的都回同一句「找不到這個代碼」', async () => {
    const mine = (await createDrops(depsFor(), { sub: 'u1', name: 'PM 小明' }, [{ filename: 'p.jpg', data: PNG }]))[0]!
    const theirs = (await createDrops(depsFor('u2', '別人'), { sub: 'u2', name: '別人' }, [{ filename: 'q.png', data: PNG }]))[0]!
    const expired = (await createDrops(depsFor(), { sub: 'u1', name: 'PM 小明' }, [{ filename: 'old.png', data: PNG }]))[0]!
    drops.rows.find(r => r.code === expired.code)!.expiresAt = new Date(Date.now() - 1000)

    const ok = await call('upload_dropped_media', { site: 'site-a', code: mine.code.toLowerCase(), alt: '圖' })
    expect(ok.isError).toBeFalsy()
    expect(json(ok)).toMatchObject({ _id: 'media-1', alt: '圖' })
    expect(fake.calls.find(c => c.path === '/dcsn/media/upload')!.body).toMatchObject({ filename: 'p.png', fileContentType: 'image/png' })
    expect(auditCalls().at(-1)).toMatchObject({ action: 'dcsn.media.upload', result: 'ok' })

    const msgs = new Set<string>()
    for (const code of [theirs.code, expired.code, 'ZZZZZZ', 'AB']) {
      const r = await call('upload_dropped_media', { site: 'site-a', code })
      expect(r.isError).toBe(true)
      msgs.add(r.content[0]!.text)
    }
    expect([...msgs]).toEqual(['找不到這個代碼'])
    expect(fake.calls.filter(c => c.path === '/dcsn/media/upload')).toHaveLength(1)
  })

  // 2026-12-14 Les 決定：AI 給上傳區連結，PM 丟完說「丟好了」，AI 把 30 分鐘內、還沒傳到這個站的檔案全部上傳，不用複製代碼。
  describe('不用複製代碼', () => {
    const ago = (code: string, min: number) => { drops.rows.find(r => r.code === code)!.createdAt = new Date(Date.now() - min * 60_000) }
    const drop = async (sub: string, filename: string) => (await createDrops(depsFor(sub), { sub, name: sub }, [{ filename, data: PNG }]))[0]!

    it('list_my_drops：只列自己的、沒過期的；附上上傳區連結；標出 30 分鐘內與已傳到哪些站', async () => {
      const a = await drop('u1', 'a.png')
      const old = await drop('u1', 'old.png')
      ago(old.code, 45)
      await drop('u2', 'theirs.png')
      const r = await call('list_my_drops', {})
      expect(r.isError).toBeFalsy()
      const out = json(r)
      expect(out.uploadUrl).toMatch(/\/dcsn\/uploads$/)
      expect(out.drops.map((d: { filename: string }) => d.filename).sort()).toEqual(['a.png', 'old.png'])
      expect(out.drops.find((d: { code: string }) => d.code === a.code)).toMatchObject({ recent: true, uploadedTo: [] })
      expect(out.drops.find((d: { code: string }) => d.code === old.code)).toMatchObject({ recent: false })
    })

    it('upload_recent_drops：30 分鐘內、還沒傳到這個站的自己的檔案全部上傳；舊的、別人的不動；再呼叫一次不重複', async () => {
      const a = await drop('u1', 'a.png')
      const b = await drop('u1', 'b.png')
      const old = await drop('u1', 'old.png')
      ago(old.code, 45)
      await drop('u2', 'theirs.png')
      const r = await call('upload_recent_drops', { site: 'site-a' })
      expect(r.isError).toBeFalsy()
      const out = json(r)
      expect(out.uploaded.map((u: { code: string }) => u.code).sort()).toEqual([a.code, b.code].sort())
      expect(out.uploaded[0].media).toMatchObject({ _id: expect.any(String) })
      expect(out.olderNotUploaded).toBe(1)
      expect(fake.calls.filter(c => c.path === '/dcsn/media/upload')).toHaveLength(2)
      expect(auditCalls().filter(x => x.action === 'dcsn.media.upload' && x.result === 'ok')).toHaveLength(2)
      expect(drops.rows.find(x => x.code === a.code)!.uploadedTo).toEqual(['site-a'])

      const again = json(await call('upload_recent_drops', { site: 'site-a' }))
      expect(again.uploaded).toEqual([])
      expect(again.note).toContain('30 分鐘')
      expect(fake.calls.filter(c => c.path === '/dcsn/media/upload')).toHaveLength(2)
    })

    it('upload_dropped_media 用過的代碼也會記上站台，upload_recent_drops 不會再傳一次', async () => {
      const a = await drop('u1', 'a.png')
      await call('upload_dropped_media', { site: 'site-a', code: a.code })
      expect(drops.rows.find(x => x.code === a.code)!.uploadedTo).toEqual(['site-a'])
      const out = json(await call('upload_recent_drops', { site: 'site-a' }))
      expect(out.uploaded).toEqual([])
    })

    it('upload_recent_drops：正式站沒打開 → 錯誤、不上傳', async () => {
      const closed = await repo.insert({ key: 'closed2', name: '關著', env: 'prod', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(PW, KEY), enabledUntil: null, createdBy: { sub: 'u', name: 'U' } })
      await drop('u1', 'a.png')
      const r = await call('upload_recent_drops', { site: 'closed2' })
      expect(r.isError).toBe(true)
      expect(fake.calls.filter(c => c.path === '/dcsn/media/upload')).toHaveLength(0)
      repo.rows.splice(repo.rows.findIndex(x => x.id === closed.id), 1)
    })
  })

  it('upload_dropped_media：紀錄在但檔案不見了 → 也是「找不到這個代碼」', async () => {
    const d = (await createDrops(depsFor(), { sub: 'u1', name: 'PM 小明' }, [{ filename: 'p.png', data: PNG }]))[0]!
    await rm(join(dir, drops.rows[0]!.path.split('/').pop()!))
    const r = await call('upload_dropped_media', { site: 'site-a', code: d.code })
    expect(r.isError).toBe(true)
    expect(r.content[0]!.text).toBe('找不到這個代碼')
  })

  it('create_category_node：POST /dcsn/category/{categoryId}/{collection}?lang=，body 照 docs；記 dcsn.category.create', async () => {
    const r = await call('create_category_node', { site: 'site-a', categoryId: 'news_category', collection: 'news', lang: 'zh-TW', name: '產業新聞', slug: 'industry-news', order: 2, parentId: 'p1' })
    expect(r.isError).toBeFalsy()
    expect(json(r)).toMatchObject({ id: 'node-1', name: '產業新聞', slug: 'industry-news' })
    const c = fake.calls.find(x => x.method === 'POST' && x.path === '/dcsn/category/news_category/news')!
    expect(c.query).toEqual({ lang: 'zh-TW' })
    expect(c.body).toEqual({ name: '產業新聞', slug: 'industry-news', order: 2, customFields: {}, parentId: 'p1' })
    expect(auditCalls().at(-1)).toMatchObject({ action: 'dcsn.category.create', result: 'ok', target: 'site-a/news_category/news/zh-TW' })
  })

  it('create_category_node：AI 帶的路徑片段含 / 或 .. 不會送出；語系不在清單也不送；slug 格式不對被擋', async () => {
    const base = { site: 'site-a', collection: 'news', lang: 'zh-TW', name: 'x', slug: 'x' }
    const r1 = await call('create_category_node', { ...base, categoryId: 'a/../../login' })
    expect(r1.isError).toBe(true)
    const r2 = await call('create_category_node', { ...base, categoryId: 'c', collection: '../schema' })
    expect(r2.isError).toBe(true)
    const r3 = await call('create_category_node', { ...base, categoryId: 'c', lang: 'xx' })
    expect(r3.isError).toBe(true)
    const r4 = await call('create_category_node', { ...base, categoryId: 'c', slug: 'a b/c' })
    expect(r4.isError).toBe(true)
    expect(fake.calls.filter(x => x.path.startsWith('/dcsn/category/') && x.method === 'POST')).toHaveLength(0)
  })

  it('create_category_node：order 沒給、這層還沒有節點時用 1；分類 id 要 encode', async () => {
    await call('create_category_node', { site: 'site-a', categoryId: 'c', collection: 'news', lang: 'en_US', name: 'N', slug: 'n' })
    const c = fake.calls.find(x => x.method === 'POST' && x.path === '/dcsn/category/c/news')!
    expect(c.body).toMatchObject({ order: 1 })
    expect(c.body).not.toHaveProperty('parentId')
  })

  it('create_category_node：order 沒給時排到同一層最後（SIT 的 {data:[…children]} 形狀；子層只看同一個父節點）', async () => {
    fake.state.categories = { data: [
      { id: 'a', order: 1, children: [] },
      { id: 'b', order: 3, children: [{ id: 'b1', order: 7, children: [] }] },
      { id: 'c', order: 2, children: [] },
    ] } as never
    await call('create_category_node', { site: 'site-a', categoryId: 'post_category', collection: 'post', lang: 'zh-TW', name: '頂層', slug: 'top' })
    await call('create_category_node', { site: 'site-a', categoryId: 'post_category', collection: 'post', lang: 'zh-TW', name: '子層', slug: 'sub', parentId: 'b' })
    await call('create_category_node', { site: 'site-a', categoryId: 'post_category', collection: 'post', lang: 'zh-TW', name: '指定', slug: 'given', order: 0 })
    const posts = fake.calls.filter(x => x.method === 'POST' && x.path === '/dcsn/category/post_category/post').map(x => (x.body as { order: number }).order)
    expect(posts).toEqual([4, 8, 0])
  })
})

describe('每日清理', () => {
  const DAY = 86_400_000
  const now = new Date('2026-12-08T04:15:00Z')
  const ago = (d: number) => new Date(now.getTime() - d * DAY)

  it('刪掉過期的上傳區檔案與紀錄、OAuth、快照；未過期的保留；檔案已經不見也不會中斷', async () => {
    const dropsRepo = memDropRepo()
    const user = { sub: 'u1', name: 'PM' }
    const d = depsFor()
    d.drops = dropsRepo
    await createDrops(d, user, [{ filename: 'old1.png', data: PNG }, { filename: 'old2.png', data: PNG }, { filename: 'fresh.png', data: PNG }])
    const [o1, o2, fresh] = dropsRepo.rows
    o1!.expiresAt = ago(1)
    o2!.expiresAt = ago(2)
    await rm(join(dir, o1!.path.split('/').pop()!)) // 檔案已經被人清掉
    fresh!.expiresAt = new Date(now.getTime() + DAY)

    const oauth = memOauthRepo()
    const t = (kind: 'access' | 'refresh', expiresAt: Date, revokedAt: Date | null = null) =>
      oauth.tokens.insert({ hash: `${kind}${Math.random()}`, kind, grantId: 'g', clientId: 'c', sub: 'u', name: '', expiresAt }).then(() => { oauth.tokenRows.at(-1)!.revokedAt = revokedAt })
    await oauth.requests.insert({ requestId: 'r-old', clientId: 'c', redirectUri: 'x', state: '', codeChallenge: 'c', resource: '', expiresAt: ago(0.1) })
    await oauth.requests.insert({ requestId: 'r-new', clientId: 'c', redirectUri: 'x', state: '', codeChallenge: 'c', resource: '', expiresAt: new Date(now.getTime() + 60_000) })
    await oauth.codes.insert({ codeHash: 'c-old', clientId: 'c', redirectUri: 'x', codeChallenge: 'c', sub: 'u', name: '', grantId: 'g', expiresAt: ago(0.1) })
    await oauth.codes.insert({ codeHash: 'c-new', clientId: 'c', redirectUri: 'x', codeChallenge: 'c', sub: 'u', name: '', grantId: 'g', expiresAt: new Date(now.getTime() + 60_000) })
    await t('access', ago(2))         // 過期超過 1 天 → 刪
    await t('access', ago(0.5))       // 剛過期 → 留
    await t('refresh', ago(31))       // 過期超過 30 天 → 刪
    await t('refresh', ago(5))        // 剛過期 → 留
    await t('refresh', new Date(now.getTime() + 20 * DAY), ago(31)) // 撤銷超過 30 天 → 刪
    await t('refresh', new Date(now.getTime() + 20 * DAY), ago(3))  // 剛撤銷 → 留
    await t('refresh', new Date(now.getTime() + 20 * DAY))          // 有效 → 留

    const snaps = memSnapshotRepo()
    for (const [age, afterVersion] of [[91, 3], [95, null], [89, 4], [1, null]] as const) {
      const row = await snaps.insert({ siteId: 's', kind: 'single', contentId: 'home', itemId: '', lang: 'zh-TW', action: 'write', before: null, actor: { sub: 'u', name: '' } })
      snaps.rows.at(-1)!.createdAt = ago(age)
      snaps.rows.at(-1)!.afterVersion = afterVersion
      void row
    }

    const store = memCleanupStore({ requests: oauth.requestRows, codes: oauth.codeRows, tokens: oauth.tokenRows, snapshots: snaps.rows })
    const out = await runDcsnCleanup({ drops: dropsRepo, files, store }, now, 90)

    expect(out).toMatchObject({ drops: 2, requests: 1, codes: 1, tokens: 3, snapshots: 2, failed: 0 })
    expect(dropsRepo.rows.map(r => r.filename)).toEqual(['fresh.png'])
    expect(await readdir(dir)).toEqual([fresh!.path.split('/').pop()])
    expect(oauth.requestRows.map(r => r.requestId)).toEqual(['r-new'])
    expect(oauth.codeRows.map(r => r.codeHash)).toEqual(['c-new'])
    expect(oauth.tokenRows).toHaveLength(4)
    expect(snaps.rows.map(r => r.afterVersion)).toEqual([4, null])
  })

  it('schema 備份超過保留天數就刪；沒執行的計畫過期就刪，執行過的計畫保留到保留天數', async () => {
    const backups = [{ createdAt: ago(91) }, { createdAt: ago(89) }, { createdAt: ago(1) }]
    const soon = new Date(now.getTime() + 10 * 60_000)
    const plans = [
      { id: 'p-expired-proposed', status: 'proposed' as const, createdAt: ago(1), expiresAt: ago(0.9) },
      { id: 'p-expired-approved', status: 'approved' as const, createdAt: ago(1), expiresAt: ago(0.9) },
      { id: 'p-rejected', status: 'rejected' as const, createdAt: ago(1), expiresAt: ago(0.9) },
      { id: 'p-live', status: 'proposed' as const, createdAt: now, expiresAt: soon },
      { id: 'p-executed-recent', status: 'executed' as const, createdAt: ago(10), expiresAt: ago(9.9) },
      { id: 'p-failed-recent', status: 'failed' as const, createdAt: ago(10), expiresAt: ago(9.9) },
      { id: 'p-executed-old', status: 'executed' as const, createdAt: ago(91), expiresAt: ago(90.9) },
      { id: 'p-failed-old', status: 'failed' as const, createdAt: ago(95), expiresAt: ago(94.9) },
    ]
    const store = memCleanupStore({ requests: [], codes: [], tokens: [], snapshots: [], backups, plans })
    const out = await runDcsnCleanup({ drops: memDropRepo(), files, store }, now, 90)
    expect(out).toMatchObject({ schemaBackups: 1, schemaPlans: 5, failed: 0 })
    expect(backups).toHaveLength(2)
    expect(plans.map(p => p.id)).toEqual(['p-live', 'p-executed-recent', 'p-failed-recent'])
  })

  it('某一步失敗不會讓其他步驟停下來', async () => {
    const dropsRepo = memDropRepo()
    const store = memCleanupStore({ requests: [], codes: [], tokens: [], snapshots: [] })
    store.deleteExpiredOauthCodes = async () => { throw new Error('db down') }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const snapCalled = vi.fn(async () => 0)
    store.deleteSnapshotsBefore = snapCalled
    const out = await runDcsnCleanup({ drops: dropsRepo, files, store }, now, 90)
    expect(out.failed).toBe(1)
    expect(snapCalled).toHaveBeenCalledOnce()
    spy.mockRestore()
  })

  it('fsDropFiles：不認路徑，只用最後一段；讀不到回 null；刪不存在的檔不丟錯', async () => {
    const path = await files.write('0b8f6d3a-1111-4222-8333-444455556666', PNG)
    expect(path).toBe('uploads/dcsn-drops/0b8f6d3a-1111-4222-8333-444455556666')
    expect((await files.read(path))!.equals(PNG)).toBe(true)
    expect(await files.read('uploads/dcsn-drops/nope')).toBeNull()
    await writeFile(join(tmpdir(), 'dcsn-outside.txt'), 'x')
    expect(await files.read('../../../../../../../tmp/dcsn-outside.txt')).toBeNull()
    await expect(files.remove('uploads/dcsn-drops/nope')).resolves.toBeUndefined()
    await files.remove(path)
    expect((await stat(dir)).isDirectory()).toBe(true)
  })
})

describe('上傳到臘腸狗：後台回應的不同形狀（2026-12-11 SIT 實測不是單一 media 物件）', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108020000009077053e0000000c4944415408d763f8cfc000000301010018dd8db40000000049454e44ae426082', 'hex')
  afterEach(() => { fake.state.uploadShape = undefined })

  it.each(['ids', 'idsObj', 'dataArr', 'nested'])('%s → 拿到完整 media 物件（只有 id 時去媒體列表查）', async (shape) => {
    fake.state.uploadShape = shape
    const session = getDcsnSession(siteCredentials(repo.rows[0]!), KEY)
    const out = await uploadToDcsn(session, { filename: 'a.png', contentType: 'image/png', data: png })
    expect(out).toMatchObject({ _id: expect.stringMatching(/^media-/), path: expect.stringContaining('/api/files/'), ext: 'png' })
  })

  it('認不得的回應 → 中文錯誤，提醒到媒體庫確認', async () => {
    fake.state.uploadShape = 'garbage'
    const session = getDcsnSession(siteCredentials(repo.rows[0]!), KEY)
    await expect(uploadToDcsn(session, { filename: 'a.png', contentType: 'image/png', data: png })).rejects.toThrow('媒體庫確認')
  })
})


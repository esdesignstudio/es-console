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
import { findUnsafeSvg } from '../../layers/dcsn/server/utils/svgSafety'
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
    users: { dev: { password: PW, role: 'admin' } },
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

describe('SVG 安全檢查（擋含 script 的 SVG）', () => {
  const svg = (inner: string, attrs = '') => Buffer.from(`<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"${attrs}>${inner}</svg>`)
  it('一般 SVG（路徑、漸層、內部 #錨點、外部 https 連結、文字）照常通過', () => {
    expect(findUnsafeSvg(SVG)).toBeNull()
    expect(findUnsafeSvg(svg('<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><path d="M0 0h10v10z" fill="url(#g)" stroke-linejoin="round"/><use href="#g"/><a href="https://example.com"><text>Click on the logo</text></a><style>.a{fill:red}</style>', ' viewBox="0 0 10 10" version="1.1"'))).toBeNull()
  })
  it('<script>：各種大小寫、命名空間前綴、標籤前空白都擋', () => {
    for (const inner of ['<script>alert(1)</script>', '<SCRIPT>alert(1)</SCRIPT>', '<ScRiPt xlink:href="x.js"/>', '<svg:script>alert(1)</svg:script>', '<html:script xmlns:html="http://www.w3.org/1999/xhtml">x</html:script>', '< script>x</script>'])
      expect(findUnsafeSvg(svg(inner)), inner).toMatch(/script/)
  })
  it('on* 事件屬性：大小寫、屬性前換行或 tab、等號前後空白、命名空間前綴都擋', () => {
    for (const [inner, attrs] of [
      ['', ' onload="alert(1)"'], ['', ' ONLOAD="alert(1)"'], ['', '\nonload="alert(1)"'], ['', '\tonLoad = "alert(1)"'],
      ['<rect width="1" height="1" onclick="x()"/>', ''], ['<rect/onmouseover="x()"/>', ''], ['<image href="a.png" onerror=\'x()\'/>', ''],
      ['<a xlink:onclick="x()">a</a>', ''], ['<animate onbegin="x()"/>', ''],
      ['<set attributeName="onmouseover" to="alert(1)"/>', ''],
    ] as const)
      expect(findUnsafeSvg(svg(inner, attrs)), inner + attrs).toMatch(/事件/)
  })
  it('javascript: 網址：href、xlink:href、大小寫、中間夾空白或換行、實體編碼的變形都擋', () => {
    for (const inner of [
      '<a href="javascript:alert(1)">x</a>', '<a xlink:href="JavaScript:alert(1)">x</a>', '<a href=" java\nscript:alert(1)">x</a>',
      '<a href="java\tscript:alert(1)">x</a>', '<a href="&#106;avascript:alert(1)">x</a>', '<a href="&#x6A;&#x61;vascript&#58;alert(1)">x</a>',
      '<a href="&#0000106;avascript:alert(1)">x</a>', '<a href="javascript&colon;alert(1)">x</a>', '<a href="jav&#x09;ascript:alert(1)">x</a>',
      '<animate attributeName="href" values="javascript:alert(1)"/>', '<a href="javascript&#x3A;x">x</a>',
    ])
      expect(findUnsafeSvg(svg(inner)), inner).toMatch(/javascript/)
  })
  it('<foreignObject>：大小寫與前綴都擋', () => {
    for (const inner of ['<foreignObject><div>x</div></foreignObject>', '<FOREIGNOBJECT/>', '<svg:foreignObject/>'])
      expect(findUnsafeSvg(svg(inner)), inner).toMatch(/foreignObject/)
  })
  it('DTD 自訂實體（可用來把 javascript: 藏起來）也擋', () => {
    const doc = Buffer.from('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY j "javascript:">]><svg xmlns="http://www.w3.org/2000/svg"><a href="&j;alert(1)">x</a></svg>')
    expect(findUnsafeSvg(doc)).toMatch(/實體/)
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
    expect(made[0]!.message).toMatch(/<script>.*不接受/)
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
    expect(Object.keys(mine[0]!).sort()).toEqual(['code', 'contentType', 'expiresAt', 'filename', 'size'])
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

  it('註冊三個工具，都不是唯讀；說明是中文', async () => {
    const { tools } = await client.listTools()
    const by = Object.fromEntries(tools.map(t => [t.name, t]))
    for (const n of ['upload_media_from_url', 'upload_dropped_media', 'create_category_node']) {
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
    const closed = await repo.insert({ key: 'closed', name: '關著', env: 'test', backendUrl: fake.base, username: 'dev', passwordEnc: encryptSecret(PW, KEY), enabledUntil: null, createdBy: { sub: 'u', name: 'U' } })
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

  it('create_category_node：order 沒給時用 1；分類 id 要 encode', async () => {
    await call('create_category_node', { site: 'site-a', categoryId: 'c', collection: 'news', lang: 'en_US', name: 'N', slug: 'n' })
    const c = fake.calls.find(x => x.method === 'POST' && x.path === '/dcsn/category/c/news')!
    expect(c.body).toMatchObject({ order: 1 })
    expect(c.body).not.toHaveProperty('parentId')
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

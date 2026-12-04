import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeEvent, stubNitroGlobals } from './nitroGlobals'

const findById = vi.hoisted(() => vi.fn())
const deleteOne = vi.hoisted(() => vi.fn())
const readCaptureDoc = vi.hoisted(() => vi.fn())
const removeCapture = vi.hoisted(() => vi.fn())
const getCaptureImages = vi.hoisted(() => vi.fn())
const create = vi.hoisted(() => vi.fn())
const enqueueCapture = vi.hoisted(() => vi.fn())
const order = vi.hoisted(() => [] as string[])
const v2Throws = vi.hoisted(() => ({ n: 0 }))
const uploadRoot = mkdtempSync(join(tmpdir(), 'figma-upload-'))
vi.mock('~~/layers/tools/server/models/FigmaCapture', () => ({ default: { findById, deleteOne, create } }))
vi.mock('~~/layers/tools/server/utils/figmaCapture/queue', () => ({ enqueueCapture, queueSnapshot: () => ({ running: null, waiting: [] }) }))
vi.mock('~~/server/utils/db', () => ({ connectDb: async () => {} }))
vi.mock('~~/server/utils/audit', () => ({ recordAudit: async () => {}, requestIp: () => '' }))
vi.mock('~~/layers/tools/server/utils/toolsUser', () => ({ requireToolsUser: async () => ({ user: { _id: 'u1', role: 'user' } }) }))
vi.mock('~~/layers/tools/server/utils/figmaCapture/pluginToken', () => ({ verifyPluginToken: async () => ({}) }))
vi.mock('~~/layers/tools/server/utils/figmaCapture/captureImages', () => ({ getCaptureImages }))
// 讓 toDrawDocV2 可以指定前 n 次丟錯，其餘照原本的轉換
vi.mock('~~/layers/tools/server/utils/figmaCapture/toDrawV2', async (orig) => {
  const m = await orig<typeof import('~~/layers/tools/server/utils/figmaCapture/toDrawV2')>()
  return {
    ...m,
    toDrawDocV2: (...a: Parameters<typeof m.toDrawDocV2>) => {
      if (v2Throws.n > 0) { v2Throws.n--; throw new Error('boom') }
      return m.toDrawDocV2(...a)
    },
  }
})
vi.mock('~~/layers/tools/server/utils/figmaCapture/storage', async (orig) => ({
  ...(await orig<typeof import('~~/layers/tools/server/utils/figmaCapture/storage')>()),
  readCaptureDoc,
  removeCapture,
  captureDir: (id: string) => join(uploadRoot, id),
  sourcePath: (id: string, slot: string) => join(uploadRoot, id, `source-${slot}.html`),
  imagePath: (id: string, imageId: string) => join(uploadRoot, id, 'images', imageId),
}))

const nitro = stubNitroGlobals({ figmaCaptureEnabled: 'true' })
const readMultipart = vi.fn(async (e: any) => e.parts)
vi.stubGlobal('readMultipartFormData', readMultipart)
type Handler = (e: unknown) => Promise<any>
const load = async (p: string) => ((await import(p)) as { default: Handler }).default
const del = await load('~~/layers/tools/server/api/tools/figma-capture/[id].delete')
const draw = await load('~~/layers/tools/server/api/figma-plugin/captures/[id]/draw.get')
const upload = await load('~~/layers/tools/server/api/tools/figma-capture/upload.post')
const image = await load('~~/layers/tools/server/api/figma-plugin/captures/[id]/images/[imageId].get')

const ID = 'a'.repeat(24)
const IMG = 'b'.repeat(16)
const record = (doc: unknown) => ({ select: () => ({ lean: async () => doc }) })
const enoent = () => Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })

let errSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  vi.clearAllMocks()
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { errSpy.mockRestore() })

describe('DELETE /api/tools/figma-capture/:id', () => {
  it('擷取進行中 → 409，不刪紀錄也不刪檔', async () => {
    findById.mockReturnValue(record({ createdByUserId: 'u1', status: 'running' }))
    await expect(del(fakeEvent({ params: { id: ID } })))
      .rejects.toMatchObject({ statusCode: 409, statusMessage: '擷取進行中，完成後才能刪除' })
    expect(deleteOne).not.toHaveBeenCalled()
    expect(removeCapture).not.toHaveBeenCalled()
  })

  it.each(['queued', 'done', 'failed'])('%s 可以刪', async (status) => {
    findById.mockReturnValue(record({ createdByUserId: 'u1', status }))
    await expect(del(fakeEvent({ params: { id: ID } }))).resolves.toEqual({ success: true })
    expect(deleteOne).toHaveBeenCalledWith({ _id: ID })
    expect(removeCapture).toHaveBeenCalledWith(ID)
  })
})

describe('GET /api/figma-plugin/captures/:id/draw', () => {
  beforeEach(() => { findById.mockReturnValue(record({ status: 'done' })) })

  it('capture.json 不存在 → 404', async () => {
    readCaptureDoc.mockRejectedValueOnce(enoent())
    await expect(draw(fakeEvent({ params: { id: ID } }))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('SVG 圖檔讀進來改畫成 svg 節點；檔案不見的照舊當圖片', async () => {
    const SVG = 'd'.repeat(16)
    const MISSING = 'c'.repeat(16)
    mkdirSync(join(uploadRoot, ID, 'images'), { recursive: true })
    writeFileSync(join(uploadRoot, ID, 'images', SVG), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="10"><rect width="5" height="5"/></svg>')
    const node = (id: number, imageId: string) => ({
      id, tag: 'img', classList: [`i${id}`], path: '', rect: { x: 0, y: id * 50, width: 40, height: 20 },
      style: { display: 'block', position: 'static', visibility: 'visible', opacity: '1' }, image: { imageId, objectFit: 'fill' }, children: [],
    })
    const body = { id: 1, tag: 'body', classList: [], path: 'body', rect: { x: 0, y: 0, width: 360, height: 300 }, style: { display: 'block', position: 'static', visibility: 'visible', opacity: '1' }, children: [node(2, SVG), node(3, MISSING)] }
    const svgAsset = (imageId: string) => ({ imageId, url: 'data:…', contentType: 'image/svg+xml', bytes: 10, ok: true })
    readCaptureDoc.mockResolvedValueOnce({
      schemaVersion: 1, url: 'x', capturedAt: 'n', images: { [SVG]: svgAsset(SVG), [MISSING]: svgAsset(MISSING) },
      viewports: { mobile: { viewport: 'mobile', width: 360, pageHeight: 300, pageBackground: 'rgb(255, 255, 255)', fonts: [], root: body, ok: true } },
    })
    const out = await draw(fakeEvent({ params: { id: ID } }))
    const kids = out.pages[0].root.children
    expect(kids.map((k: any) => k.kind)).toEqual(['svg', 'image'])
    expect(kids[0].svg).toMatch(/^<svg width="40" height="20"/)
  })

  const v2Doc = () => {
    const h = { id: 2, tag: 'h2', classList: [], path: '', rect: { x: 0, y: 0, width: 300, height: 40 }, style: { display: 'block', position: 'static', visibility: 'visible', opacity: '1', 'font-family': 'Arial', 'font-size': '20px', 'font-weight': '400', 'line-height': '24px', color: 'rgb(0, 0, 0)', 'background-color': 'rgb(255, 0, 0)' }, text: { characters: 'Hi', runs: [{ start: 0, end: 2, style: {} }] }, children: [] }
    const body = { id: 1, tag: 'body', classList: [], path: 'body', rect: { x: 0, y: 0, width: 360, height: 300 }, style: { display: 'block', position: 'static', visibility: 'visible', opacity: '1' }, children: [h] }
    return { schemaVersion: 1, url: 'x', capturedAt: 'n', images: {}, viewports: { mobile: { viewport: 'mobile', width: 360, pageHeight: 300, pageBackground: 'rgb(255, 255, 255)', fonts: [], root: body, ok: true } } }
  }

  it('沒帶 pluginVersion → 回傳 v1（沒有 version 欄位）', async () => {
    readCaptureDoc.mockResolvedValueOnce(v2Doc())
    const out = await draw(fakeEvent({ params: { id: ID } }))
    expect('version' in out).toBe(false)
    expect('tokens' in out).toBe(false)
  })

  it('pluginVersion=2.0.0 → version 2 + tokens；styles=0 → 沒有 tokens', async () => {
    readCaptureDoc.mockResolvedValueOnce(v2Doc())
    const a = await draw(fakeEvent({ params: { id: ID }, query: { pluginVersion: '2.0.0' } }))
    expect(a.version).toBe(2)
    expect(a.tokens.colors.length).toBeGreaterThan(0)
    readCaptureDoc.mockResolvedValueOnce(v2Doc())
    const b = await draw(fakeEvent({ params: { id: ID }, query: { pluginVersion: '2.0.0', styles: '0' } }))
    expect(b.version).toBe(2)
    expect('tokens' in b).toBe(false)
  })

  const cardsDoc = () => {
    const st = { display: 'block', position: 'static', visibility: 'visible', opacity: '1', 'font-family': 'Arial', 'font-size': '20px', 'font-weight': '400', 'line-height': '24px', color: 'rgb(0, 0, 0)' }
    const card = (id: number, x: number, title: string) => ({
      id, tag: 'div', classList: ['card'], path: '', rect: { x, y: 0, width: 300, height: 100 }, style: { ...st, 'background-color': 'rgb(255, 255, 255)' },
      children: [{ id: id + 1, tag: 'h3', classList: [], path: '', rect: { x, y: 0, width: 300, height: 24 }, style: st, text: { characters: title, runs: [] }, children: [] }],
    })
    const body = { id: 1, tag: 'body', classList: [], path: 'body', rect: { x: 0, y: 0, width: 1440, height: 300 }, style: { ...st, display: 'flex', 'flex-direction': 'row', 'align-items': 'flex-start' }, children: [card(10, 0, 'A'), card(20, 320, 'B'), card(30, 640, 'C')] }
    return { schemaVersion: 1, url: 'x', capturedAt: 'n', images: {}, viewports: { desktop: { viewport: 'desktop', width: 1440, pageHeight: 300, pageBackground: 'rgb(255, 255, 255)', fonts: [], root: body, ok: true } } }
  }

  it('版本分流：沒帶版本 / 2.0.0 不會有 instance 或 components；2.1.0 才有；components=0 關掉', async () => {
    const get = async (query: Record<string, string>) => {
      readCaptureDoc.mockResolvedValueOnce(cardsDoc())
      return draw(fakeEvent({ params: { id: ID }, query }))
    }
    for (const q of [{}, { pluginVersion: '1.9.9' }, { pluginVersion: '2.0.0' }]) {
      const out = await get(q)
      expect(JSON.stringify(out)).not.toContain('"instance"')
      expect('components' in out).toBe(false)
      expect('notes' in out).toBe(false)
    }
    const v21 = await get({ pluginVersion: '2.1.0' })
    expect(v21.components.length).toBeGreaterThan(0)
    expect(JSON.stringify(v21.pages)).toContain('"instance"')
    expect(v21.notes).toEqual({ notInstanced: 0 })
    const off = await get({ pluginVersion: '2.1.0', components: '0' })
    expect('components' in off).toBe(false)
    expect(JSON.stringify(off)).not.toContain('"instance"')
  })

  it('drawFeatures：2.0.0 沒有 components；2.1.0 有；1.9.9 全部 false；亂寫的版本字串 → 全部 false', async () => {
    const { drawFeatures } = (await import('~~/layers/tools/server/api/figma-plugin/captures/[id]/draw.get')) as any
    const off = { v2: false, styles: false, components: false }
    expect(drawFeatures({})).toEqual(off)
    expect(drawFeatures({ pluginVersion: '1.9.9' })).toEqual(off)
    expect(drawFeatures({ pluginVersion: 'abc' })).toEqual(off)
    expect(drawFeatures({ pluginVersion: '2.0.0' })).toEqual({ v2: true, styles: true, components: false })
    expect(drawFeatures({ pluginVersion: '2.1.0' })).toEqual({ v2: true, styles: true, components: true })
    expect(drawFeatures({ pluginVersion: '2.1.0', styles: '0', components: '0' })).toEqual({ v2: true, styles: false, components: false })
  })

  it('v2 轉換丟錯 → 記 log，改回不帶樣式與元件的 v2（200）', async () => {
    readCaptureDoc.mockResolvedValueOnce(cardsDoc())
    v2Throws.n = 1
    const out = await draw(fakeEvent({ params: { id: ID }, query: { pluginVersion: '2.1.0' } }))
    expect(out.version).toBe(2)
    expect('tokens' in out).toBe(false)
    expect('components' in out).toBe(false)
    expect(JSON.stringify(out)).not.toContain('"instance"')
    expect(errSpy.mock.calls.some(c => String(c[0]).includes(ID))).toBe(true)
  })

  it('v2 轉換連退回版也丟錯 → 500', async () => {
    readCaptureDoc.mockResolvedValueOnce(cardsDoc())
    v2Throws.n = 2
    await expect(draw(fakeEvent({ params: { id: ID }, query: { pluginVersion: '2.1.0' } }))).rejects.toMatchObject({ statusCode: 500 })
    v2Throws.n = 0
  })

  it('其他錯誤（檔案壞掉）→ 記 log 並回 500', async () => {
    readCaptureDoc.mockRejectedValueOnce(new SyntaxError('Unexpected end of JSON input'))
    await expect(draw(fakeEvent({ params: { id: ID } }))).rejects.toMatchObject({ statusCode: 500 })
    expect(errSpy).toHaveBeenCalled()
  })
})

describe('GET /api/figma-plugin/captures/:id/images/:imageId', () => {
  const ev = () => fakeEvent({ params: { id: ID, imageId: IMG } })
  beforeEach(() => { findById.mockReturnValue(record({ status: 'done' })) })

  it('紀錄不存在 → 404', async () => {
    findById.mockReturnValue(record(null))
    await expect(image(ev())).rejects.toMatchObject({ statusCode: 404 })
  })

  it('capture.json 不存在 → 404', async () => {
    getCaptureImages.mockRejectedValueOnce(enoent())
    await expect(image(ev())).rejects.toMatchObject({ statusCode: 404 })
  })

  it('讀 capture.json 的其他錯誤 → 記 log 並回 500', async () => {
    getCaptureImages.mockRejectedValueOnce(new SyntaxError('bad json'))
    await expect(image(ev())).rejects.toMatchObject({ statusCode: 500 })
    expect(errSpy).toHaveBeenCalled()
  })

  it('圖片檔不存在 → 404', async () => {
    getCaptureImages.mockResolvedValueOnce({ [IMG]: { imageId: IMG, url: 'x', contentType: 'image/png', bytes: 1, ok: true } })
    await expect(image(ev())).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('POST /api/tools/figma-capture/upload', () => {
  const html = (body = '') => Buffer.from(`<!DOCTYPE html><html><body>${body}</body></html>`)
  const part = (filename: string, data: Buffer = html(filename)) => ({ name: 'files', filename, data })
  const ev = (parts: ReturnType<typeof part>[], contentLength: string | null = '1000') =>
    fakeEvent({ parts, headers: contentLength === null ? {} : { 'content-length': contentLength } })
  let seq = 0
  beforeEach(() => {
    nitro.config.figmaCaptureEnabled = 'true'
    order.length = 0
    readMultipart.mockClear()
    create.mockImplementation(async () => {
      seq++
      return { _id: seq.toString(16).padStart(24, '0'), importCode: `CODE${seq}` }
    })
    enqueueCapture.mockImplementation((id: string) => { order.push(`enqueue:${id}`) })
  })

  it('總開關關閉 → 503', async () => {
    nitro.config.figmaCaptureEnabled = 'false'
    await expect(upload(ev([part('a.html')]))).rejects.toMatchObject({ statusCode: 503, statusMessage: '網頁轉 Figma 尚未啟用' })
  })

  it('依檔名分組建紀錄、寫檔，且全部寫完才 enqueue', async () => {
    const res = await upload(ev([part('01_首頁.html'), part('01_首頁_桌機.html'), part('dir\\sub/02_選單(展開).html')]))
    expect(create).toHaveBeenCalledTimes(2)
    const first = create.mock.calls[0]![0]
    expect(first.url).toBe('上傳：01_首頁')
    expect(first.source).toBe('upload')
    expect(first.label).toBe('01_首頁')
    expect(first.uploadFiles).toEqual([
      { viewport: 'mobile', fileName: '01_首頁.html', bytes: html('01_首頁.html').length },
      { viewport: 'desktop', fileName: '01_首頁_桌機.html', bytes: html('01_首頁_桌機.html').length },
    ])
    expect(create.mock.calls[1]![0].uploadFiles[0].fileName).toBe('02_選單(展開).html')
    expect(create.mock.calls[0]![0].batchId).toBe(create.mock.calls[1]![0].batchId)
    expect(enqueueCapture).toHaveBeenCalledTimes(2)
    // enqueue 時所有檔案都已存在
    for (const c of res.data.captures) {
      expect(existsSync(join(uploadRoot, c.id))).toBe(true)
    }
    expect(res.data.batchId).toBe(first.batchId)
    expect(res.data.captures[0]).toMatchObject({ label: '01_首頁', importCode: expect.stringMatching(/^CODE\d+$/) })
    expect(readFileSync(join(uploadRoot, res.data.captures[0].id, 'source-desktop.html'), 'utf8')).toContain('01_首頁_桌機.html')
  })

  it('enqueue 發生在所有寫檔之後', async () => {
    const res = await upload(ev([part('a.html'), part('b.html')]))
    // 兩筆紀錄、每筆一個檔；兩次 enqueue 時檔案都已經在磁碟上
    expect(order).toEqual(res.data.captures.map((c: any) => `enqueue:${c.id}`))
    let existingAtFirstEnqueue = 0
    enqueueCapture.mockImplementationOnce((id: string) => {
      for (const c of res.data.captures) existingAtFirstEnqueue += existsSync(join(uploadRoot, c.id, 'source-auto.html')) ? 1 : 0
      order.push(`enqueue:${id}`)
    })
    await upload(ev([part('c.html')]))
    expect(existingAtFirstEnqueue).toBe(2)
  })

  it('沒有 Content-Length → 413，不讀 body', async () => {
    await expect(upload(ev([part('a.html')], null)))
      .rejects.toMatchObject({ statusCode: 413, statusMessage: '檔案合計超過 100MB' })
    expect(readMultipart).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('Content-Length 超過 101MB → 413，不讀 body', async () => {
    await expect(upload(ev([part('a.html')], String(101 * 1024 * 1024 + 1))))
      .rejects.toMatchObject({ statusCode: 413, statusMessage: '檔案合計超過 100MB' })
    expect(readMultipart).not.toHaveBeenCalled()
  })

  it('PNG 內容改名 fake.html → 400，不建紀錄', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    await expect(upload(ev([part('ok.html'), part('fake.html', png)])))
      .rejects.toMatchObject({ statusCode: 400, statusMessage: expect.stringContaining('fake.html') })
    expect(create).not.toHaveBeenCalled()
    expect(enqueueCapture).not.toHaveBeenCalled()
  })

  it('BOM 與前導空白、<html 開頭、大小寫不拘都接受', async () => {
    await upload(ev([
      part('a.html', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('  \n<HTML><body/></HTML>')])),
      part('b.htm', Buffer.from('<!doctype HTML>')),
    ]))
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('副檔名不是 html/htm → 400', async () => {
    await expect(upload(ev([part('logo.png', html())])))
      .rejects.toMatchObject({ statusCode: 400, statusMessage: 'logo.png 不是 HTML 檔' })
    expect(create).not.toHaveBeenCalled()
  })

  it('空檔名 → 400', async () => {
    await expect(upload(ev([part('')]))).rejects.toMatchObject({ statusCode: 400 })
    expect(create).not.toHaveBeenCalled()
  })

  it('21 個檔 → 400', async () => {
    const parts = Array.from({ length: 21 }, (_, i) => part(`p${i}.html`))
    await expect(upload(ev(parts))).rejects.toMatchObject({ statusCode: 400, statusMessage: '一次最多 20 個檔案' })
    expect(create).not.toHaveBeenCalled()
  })

  it('單檔 20MB + 1 byte → 400，剛好 20MB 通過', async () => {
    const big = (n: number) => Buffer.concat([Buffer.from('<!doctype html>'), Buffer.alloc(n - 15)])
    await expect(upload(ev([part('01_首頁.html', big(20 * 1024 * 1024 + 1))])))
      .rejects.toMatchObject({ statusCode: 400, statusMessage: '01_首頁.html 超過 20MB' })
    expect(create).not.toHaveBeenCalled()
    await expect(upload(ev([part('ok.html', big(20 * 1024 * 1024))]))).resolves.toMatchObject({ success: true })
  })

  it('合計超過 100MB → 400', async () => {
    const big = Buffer.concat([Buffer.from('<!doctype html>'), Buffer.alloc(20 * 1024 * 1024 - 15)])
    const parts = Array.from({ length: 6 }, (_, i) => part(`p${i}.html`, big))
    await expect(upload(ev(parts))).rejects.toMatchObject({ statusCode: 400, statusMessage: '檔案合計超過 100MB' })
    expect(create).not.toHaveBeenCalled()
  })

  it('寫檔失敗 → 刪掉本次紀錄與資料夾，回 500', async () => {
    // 同名檔案已存在為資料夾 → writeFile 會失敗
    const { mkdirSync } = await import('node:fs')
    const ids = ['c'.repeat(24), 'd'.repeat(24)]
    let n = 0
    create.mockImplementation(async () => ({ _id: ids[n++], importCode: 'X' }))
    mkdirSync(join(uploadRoot, ids[1]!, 'source-auto.html'), { recursive: true })
    errSpy.mockImplementation(() => {})
    await expect(upload(ev([part('a.html'), part('b.html')])))
      .rejects.toMatchObject({ statusCode: 500, statusMessage: '上傳失敗，請重試' })
    expect(deleteOne).toHaveBeenCalledTimes(2)
    expect(removeCapture).toHaveBeenCalledTimes(2)
    expect(enqueueCapture).not.toHaveBeenCalled()
  })
})

import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CAPTURE_SCHEMA_VERSION, type RawNode } from '~~/layers/tools/shared/figma-capture/types'

const exists = vi.hoisted(() => vi.fn())
const updateOne = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock('~~/layers/tools/server/models/FigmaCapture', () => ({ default: { exists, updateOne } }))

const { finishCapture, resolveImages, MAX_ELEMENT_SHOTS, OVERFLOW_IMAGE_KEY, withViewportRetry, errorText } = await import('~~/layers/tools/server/utils/figmaCapture/capture')
type VR = Parameters<typeof resolveImages>[0][number]

const ID = 'c'.repeat(24)
const PNG = (n: number) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(n - 8, 7)])

function node(id: number, imageId?: string): RawNode {
  return {
    id, tag: 'div', classList: [], path: `p${id}`, rect: { x: 0, y: 0, width: 10, height: 10 }, style: {}, children: [],
    ...(imageId ? { image: { imageId, objectFit: 'fill' } } : {}),
  }
}

function result(children: RawNode[], extra: Partial<VR> = {}): VR {
  return {
    viewport: 'desktop',
    capture: {
      viewport: 'desktop', width: 1440, pageHeight: 100, pageBackground: 'rgb(255, 255, 255)', fonts: [],
      root: { ...node(0), tag: 'body', children }, ok: true,
    },
    imageUrls: {},
    screenshot: PNG(16),
    elementShots: {},
    ...extra,
  }
}

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'figcap-finish-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  exists.mockReset()
  updateOne.mockClear()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

describe('resolveImages 上限', () => {
  it('每個 viewport 最多 50 張元素截圖；略過的標成 TOO_MANY_IMAGES', async () => {
    expect(MAX_ELEMENT_SHOTS).toBe(50)
    const r = result([node(1, 'screenshot:a'), node(2, 'screenshot:b')], {
      elementShots: { 'screenshot:a': PNG(20) },
      skippedShots: ['screenshot:b'],
    })
    const { images } = await resolveImages([r], join(dir, 'img'))
    const [a, b] = r.capture.root.children.map(n => images[n.image!.imageId]!)
    expect(a).toMatchObject({ ok: true, bytes: 20 })
    expect(b).toMatchObject({ ok: false, error: 'TOO_MANY_IMAGES' })
  })

  it('元素截圖計入 200MB 總量：超過的截圖 TOTAL_LIMIT，下載只能用剩下的額度', async () => {
    const d = `data:image/png;base64,${PNG(15).toString('base64')}`
    const r = result([node(1, 'screenshot:a'), node(2, 'screenshot:b'), node(3, 'u1')], {
      elementShots: { 'screenshot:a': PNG(40), 'screenshot:b': PNG(40) },
      imageUrls: { u1: d },
    })
    const { images } = await resolveImages([r], join(dir, 'img'), { maxTotalBytes: 50 })
    const [a, b, u] = r.capture.root.children.map(n => images[n.image!.imageId]!)
    expect(a).toMatchObject({ ok: true })
    expect(b).toMatchObject({ ok: false, error: 'TOTAL_LIMIT' })
    expect(u).toMatchObject({ ok: false, error: 'TOTAL_LIMIT' })   // 只剩 10 bytes
  })

  it('data URL 圖片的 ImageAsset.url 不存 base64', async () => {
    const d = `data:image/png;base64,${PNG(40).toString('base64')}`
    const r = result([node(1, 'u1')], { imageUrls: { u1: d } })
    const { images } = await resolveImages([r], join(dir, 'img'))
    expect(images[r.capture.root.children[0]!.image!.imageId]).toMatchObject({ ok: true, url: 'data:…' })
  })

  it('頁內超過 1500 個網址的節點（overflow key）對到 TOO_MANY_IMAGES', async () => {
    const r = result([node(1, OVERFLOW_IMAGE_KEY)])
    r.capture.root.children[0]!.backgroundImageIds = [OVERFLOW_IMAGE_KEY]
    const { images } = await resolveImages([r], join(dir, 'img'))
    const n = r.capture.root.children[0]!
    expect(images[n.image!.imageId]).toMatchObject({ ok: false, error: 'TOO_MANY_IMAGES' })
    expect(images[n.backgroundImageIds![0]!]).toMatchObject({ ok: false, error: 'TOO_MANY_IMAGES' })
  })
})

describe('finishCapture', () => {
  it('寫入前紀錄已被刪除 → 不寫 capture.json、清掉已下載的資料夾、不更新紀錄', async () => {
    const capDir = join(dir, 'uploads', 'figma-captures', ID)
    await mkdir(join(capDir, 'images'), { recursive: true })
    await writeFile(join(capDir, 'images', 'x'), 'x')
    exists.mockResolvedValueOnce(null)
    const wrote = await finishCapture(ID, 'https://example.com/', [result([])], {})
    expect(wrote).toBe(false)
    await expect(stat(capDir)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(updateOne).not.toHaveBeenCalled()
  })

  it('紀錄還在 → 寫 capture.json（schemaVersion 取常數）並標成 done', async () => {
    exists.mockResolvedValueOnce({ _id: ID })
    const wrote = await finishCapture(ID, 'https://example.com/', [result([])], {})
    expect(wrote).toBe(true)
    const doc = JSON.parse(await readFile(join(dir, 'uploads', 'figma-captures', ID, 'capture.json'), 'utf8'))
    expect(doc.schemaVersion).toBe(CAPTURE_SCHEMA_VERSION)
    expect(updateOne).toHaveBeenCalledWith({ _id: ID }, expect.objectContaining({ $set: expect.objectContaining({ status: 'done' }) }))
  })
})

describe('withViewportRetry（視窗寬度不符時換新連線重試一次）', () => {
  const ok = () => result([])
  const mismatch = () => { const r = result([]); r.capture = { ...r.capture, ok: false, error: 'VIEWPORT_MISMATCH' }; return r }

  it('第一次寬度不符就重試，第二次成功即回傳成功結果', async () => {
    const attempt = vi.fn().mockResolvedValueOnce(mismatch()).mockResolvedValueOnce(ok())
    const r = await withViewportRetry(attempt)
    expect(attempt).toHaveBeenCalledTimes(2)
    expect(r.capture.ok).toBe(true)
  })

  it('最多重試一次，兩次都不符就回傳失敗', async () => {
    const attempt = vi.fn().mockResolvedValue(mismatch())
    const r = await withViewportRetry(attempt)
    expect(attempt).toHaveBeenCalledTimes(2)
    expect(r.capture.error).toBe('VIEWPORT_MISMATCH')
  })

  it('其他錯誤或成功都不重試', async () => {
    const failed = result([]); failed.capture = { ...failed.capture, ok: false, error: 'TIMEOUT' }
    const a1 = vi.fn().mockResolvedValue(failed)
    await withViewportRetry(a1)
    expect(a1).toHaveBeenCalledTimes(1)
    const a2 = vi.fn().mockResolvedValue(ok())
    await withViewportRetry(a2)
    expect(a2).toHaveBeenCalledTimes(1)
  })

  it('VIEWPORT_MISMATCH 有中文說明', () => {
    expect(errorText('VIEWPORT_MISMATCH')).toMatch(/視窗寬度/)
  })
})

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RawNode } from '~~/layers/tools/shared/figma-capture/types'

const findById = vi.hoisted(() => vi.fn())
const updateOne = vi.hoisted(() => vi.fn(async () => ({})))
const withBrowser = vi.hoisted(() => vi.fn())
const detectDesignWidth = vi.hoisted(() => vi.fn())
vi.mock('~~/layers/tools/server/models/FigmaCapture', () => ({ default: { findById, updateOne } }))
vi.mock('~~/server/utils/db', () => ({ connectDb: async () => {} }))
vi.mock('~~/layers/tools/server/utils/figmaCapture/browser', async orig => ({
  ...(await orig<typeof import('~~/layers/tools/server/utils/figmaCapture/browser')>()),
  withBrowser,
  releaseBrowser: async () => {},
}))
vi.mock('~~/layers/tools/server/utils/figmaCapture/designWidth', () => ({ detectDesignWidth }))

const { planUploadViewports, labelOuterContainer, runCapture, errorText } = await import('~~/layers/tools/server/utils/figmaCapture/capture')
const { sourcePath } = await import('~~/layers/tools/server/utils/figmaCapture/storage')

describe('planUploadViewports', () => {
  it.each([
    ['desktop', 1920, [{ viewport: 'desktop', width: 1920 }]],
    ['desktop', null, [{ viewport: 'desktop', width: 1440 }]],
    ['mobile', 360, [{ viewport: 'mobile', width: 360 }]],
    ['mobile', null, [{ viewport: 'mobile', width: 390 }]],
    ['mobile', 1440, [{ viewport: 'desktop', width: 1440 }]],
    ['mobile', 768, [{ viewport: 'desktop', width: 768 }]],
    ['desktop', 360, [{ viewport: 'desktop', width: 360 }]],
    ['auto', 768, [{ viewport: 'desktop', width: 768 }]],
    ['auto', 767, [{ viewport: 'mobile', width: 767 }]],
    ['auto', null, [{ viewport: 'desktop', width: 1440 }, { viewport: 'mobile', width: 390 }]],
  ] as const)('%s + %s', (kind, w, expected) => {
    expect(planUploadViewports(kind, w)).toEqual(expected)
  })
})

function node(id: number, width: number, height: number, extra: Partial<RawNode> = {}): RawNode {
  return { id, tag: 'div', classList: [], path: `p${id}`, rect: { x: 0, y: 0, width, height }, style: {}, children: [], ...extra }
}

describe('labelOuterContainer', () => {
  it('跳過 0×0，第一個可見子節點拿到 label', () => {
    const root = { ...node(0, 360, 800), tag: 'body', children: [node(1, 0, 0), node(2, 360, 800), node(3, 360, 100)] }
    labelOuterContainer(root, '01_首頁')
    expect(root.children.map(c => c.dataName)).toEqual([undefined, '01_首頁', undefined])
  })

  it('已有 dataName 的不覆寫', () => {
    const root = { ...node(0, 360, 800), tag: 'body', children: [node(1, 360, 800, { dataName: '主容器' })] }
    labelOuterContainer(root, '01_首頁')
    expect(root.children[0]!.dataName).toBe('主容器')
  })
})

describe('sourcePath', () => {
  it('<dir>/source-<slot>.html；不合法的 id 丟例外', () => {
    expect(sourcePath('a'.repeat(24), 'mobile')).toMatch(/[\\/]a{24}[\\/]source-mobile\.html$/)
    expect(() => sourcePath('../x', 'mobile')).toThrow()
  })

  it('不合法的 slot 丟例外', () => {
    expect(() => sourcePath('a'.repeat(24), '../x' as 'mobile')).toThrow()
  })
})

describe('runCapture 上傳分支', () => {
  const ID = 'd'.repeat(24)
  let dir: string
  let errSpy: ReturnType<typeof vi.spyOn>
  // 假瀏覽器：開 context 就以導覽錯誤失敗 → 每個 viewport 都失敗，流程走到「全部失敗」
  const fakeBrowser = { createBrowserContext: () => Promise.reject(new Error('net::ERR_FAILED')) }

  beforeEach(async () => {
    vi.clearAllMocks()
    dir = await mkdtemp(join(tmpdir(), 'figcap-upload-'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    withBrowser.mockImplementation(async (fn: (b: unknown) => Promise<unknown>) => fn(fakeBrowser))
  })
  afterEach(async () => {
    errSpy.mockRestore()
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  })

  const rec = (uploadFiles: unknown[]) => ({
    lean: async () => ({ url: '上傳：01_首頁', source: 'upload', label: '01_首頁', uploadFiles }),
  })
  const failedSet = () => updateOne.mock.calls.map(c => (c as unknown[])[1] as { $set: Record<string, any> })
    .find(u => u.$set.status === 'failed')!.$set

  it('auto 檔 + 流體寬度：判斷寬度一次，再各用自己的連線擷取 desktop 1440 與 mobile 390', async () => {
    await mkdir(join(dir, 'uploads', 'figma-captures', ID), { recursive: true })
    await writeFile(sourcePath(ID, 'auto'), '<!doctype html><p>hi</p>')
    findById.mockReturnValue(rec([{ viewport: 'auto', fileName: '01_首頁.html', bytes: 24 }]))
    detectDesignWidth.mockResolvedValue(null)

    await runCapture(ID)

    // 判斷寬度自己開量測連線（這裡被 mock），擷取才用 withBrowser
    expect(detectDesignWidth).toHaveBeenCalledWith('<!doctype html><p>hi</p>')
    // 失敗不是 VIEWPORT_MISMATCH，不重試 → 每個 viewport 一條連線
    expect(withBrowser.mock.calls.map(c => c[1])).toEqual([{ width: 1440, height: 900 }, { width: 390, height: 844 }])
    const set = failedSet()
    expect(set.viewports).toEqual({
      desktop: { ok: false, error: errorText('UPLOAD_OPEN_FAILED'), nodeCount: 0, pageHeight: 0 },
      mobile: { ok: false, error: errorText('UPLOAD_OPEN_FAILED'), nodeCount: 0, pageHeight: 0 },
    })
    expect(errorText('UPLOAD_OPEN_FAILED')).toBe('無法開啟上傳的 HTML')
    const messages = updateOne.mock.calls.map(c => ((c as unknown[])[1] as any).$set?.progress?.message).filter(Boolean)
    expect(messages).toContain('上傳檔擷取中（01_首頁.html）')
  })

  it('固定寬手機檔：以設計寬度擷取', async () => {
    await mkdir(join(dir, 'uploads', 'figma-captures', ID), { recursive: true })
    await writeFile(sourcePath(ID, 'mobile'), '<!doctype html>')
    findById.mockReturnValue(rec([{ viewport: 'mobile', fileName: 'm.html', bytes: 15 }]))
    detectDesignWidth.mockResolvedValue(360)

    await runCapture(ID)

    expect(withBrowser.mock.calls.map(c => c[1])).toEqual([{ width: 360, height: 844 }])
    expect(Object.keys(failedSet().viewports)).toEqual(['mobile'])
  })

  it('手機檔但設計寬度 1440：以桌機設定擷取 1440', async () => {
    await mkdir(join(dir, 'uploads', 'figma-captures', ID), { recursive: true })
    await writeFile(sourcePath(ID, 'mobile'), '<!doctype html>')
    findById.mockReturnValue(rec([{ viewport: 'mobile', fileName: 'm.html', bytes: 15 }]))
    detectDesignWidth.mockResolvedValue(1440)

    await runCapture(ID)

    expect(withBrowser.mock.calls.map(c => c[1])).toEqual([{ width: 1440, height: 900 }])
    expect(Object.keys(failedSet().viewports)).toEqual(['desktop'])
  })

  it('來源檔不見：該檔的 viewport 以 UPLOAD_OPEN_FAILED 失敗，不開瀏覽器', async () => {
    findById.mockReturnValue(rec([{ viewport: 'desktop', fileName: 'd.html', bytes: 10 }]))

    await runCapture(ID)

    expect(withBrowser).not.toHaveBeenCalled()
    expect(failedSet()).toMatchObject({
      error: '無法開啟上傳的 HTML',
      viewports: { desktop: { ok: false, error: '無法開啟上傳的 HTML' } },
    })
  })
})

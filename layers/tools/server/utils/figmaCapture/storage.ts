import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CaptureDoc, ViewportKey } from '~~/layers/tools/shared/figma-capture/types'

const ID_RE = /^[0-9a-f]{24}$/i

function assertId(id: string): void {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('Invalid capture id')
}

export function captureDir(id: string): string {
  assertId(id)
  return join(process.cwd(), 'uploads', 'figma-captures', id)
}

export async function writeCaptureDoc(id: string, doc: CaptureDoc): Promise<void> {
  const dir = captureDir(id)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'capture.json'), JSON.stringify(doc))
}

export async function readCaptureDoc(id: string): Promise<CaptureDoc> {
  return JSON.parse(await readFile(join(captureDir(id), 'capture.json'), 'utf8')) as CaptureDoc
}

export function screenshotPath(id: string, vp: ViewportKey): string {
  if (vp !== 'desktop' && vp !== 'mobile') throw new Error('Invalid viewport')
  return join(captureDir(id), `screenshot-${vp}.png`)
}

/** 上傳的 HTML 原始檔：`<dir>/source-<slot>.html`（slot 是上傳時的類別，`auto` = 待判斷） */
export function sourcePath(id: string, slot: 'desktop' | 'mobile' | 'auto'): string {
  if (slot !== 'desktop' && slot !== 'mobile' && slot !== 'auto') throw new Error('Invalid source slot')
  return join(captureDir(id), `source-${slot}.html`)
}

export function imagePath(id: string, imageId: string): string {
  if (!/^[0-9a-f]{16}$/i.test(imageId)) throw new Error('Invalid image id')
  return join(captureDir(id), 'images', imageId)
}

/** 檔案或資料夾不存在（只有這種情況該回 404，其他讀檔錯誤是 500）。 */
export function isMissingFile(e: unknown): boolean {
  return (e as NodeJS.ErrnoException)?.code === 'ENOENT'
}

export async function removeCapture(id: string): Promise<void> {
  await rm(captureDir(id), { recursive: true, force: true })
}

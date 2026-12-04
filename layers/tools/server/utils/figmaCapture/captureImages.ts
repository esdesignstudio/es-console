import type { ImageAsset } from '~~/layers/tools/shared/figma-capture/types'
import { readCaptureDoc } from './storage'

// 外掛匯入一頁會連續要上百張圖；每張都重新 parse 整份 capture.json（可能好幾 MB）太浪費，
// 所以把每筆擷取的 images 對照表短暫快取起來。擷取完成後 images 不會再變，只有可能整筆被刪；
// 被刪的情況由呼叫端讀檔失敗時回 404 處理。
const TTL_MS = 5 * 60 * 1000
const MAX_ENTRIES = 20
const cache = new Map<string, { images: Record<string, ImageAsset>; at: number }>()

export async function getCaptureImages(id: string): Promise<Record<string, ImageAsset>> {
  const hit = cache.get(id)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.images

  const { images } = await readCaptureDoc(id)
  cache.delete(id)
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!)
  cache.set(id, { images: images ?? {}, at: Date.now() })
  return images ?? {}
}

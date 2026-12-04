// 清掉 uploads/figma-captures/ 下沒有 DB 紀錄的資料夾（擷取中途被刪、刪除時移檔失敗等留下的孤兒）。
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

const ID_RE = /^[0-9a-f]{24}$/i
const DAY_MS = 24 * 60 * 60 * 1000

export interface SweepOpts {
  root: string
  hasRecord: (id: string) => Promise<boolean>
  /** 資料夾 mtime 至少要多舊才刪（預設 1 天，避免刪到剛建立、紀錄還沒查到的擷取） */
  minAgeMs?: number
}

/** 回傳刪掉的 id。只處理名稱是 24 碼 hex 的資料夾。 */
export async function sweepOrphanCaptureDirs(o: SweepOpts): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(o.root)
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return []
    throw e
  }
  const cutoff = Date.now() - (o.minAgeMs ?? DAY_MS)
  const removed: string[] = []
  for (const name of names) {
    if (!ID_RE.test(name)) continue
    const p = join(o.root, name)
    const st = await stat(p).catch(() => null)
    if (!st?.isDirectory() || st.mtimeMs > cutoff) continue
    if (await o.hasRecord(name)) continue
    await rm(p, { recursive: true, force: true })
    removed.push(name)
  }
  return removed
}

import { mkdir, mkdtemp, readdir, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sweepOrphanCaptureDirs } from '~~/layers/tools/server/utils/figmaCapture/sweep'

const DAY = 24 * 60 * 60 * 1000
let root: string

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'figcap-sweep-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function dirAged(name: string, ageMs: number) {
  const p = join(root, name)
  await mkdir(join(p, 'images'), { recursive: true })
  const t = new Date(Date.now() - ageMs)
  await utimes(p, t, t)
}

describe('sweepOrphanCaptureDirs', () => {
  it('只刪「沒有 DB 紀錄且超過 1 天」的擷取資料夾', async () => {
    const orphanOld = 'a'.repeat(24)
    const orphanNew = 'b'.repeat(24)
    const kept = 'c'.repeat(24)
    await dirAged(orphanOld, 2 * DAY)
    await dirAged(orphanNew, 60 * 1000)
    await dirAged(kept, 2 * DAY)
    await dirAged('not-a-capture', 2 * DAY)

    const removed = await sweepOrphanCaptureDirs({ root, hasRecord: async id => id === kept })
    expect(removed).toEqual([orphanOld])
    expect((await readdir(root)).sort()).toEqual([orphanNew, kept, 'not-a-capture'].sort())
  })

  it('根目錄不存在時回傳空陣列', async () => {
    await expect(sweepOrphanCaptureDirs({ root: join(root, 'missing'), hasRecord: async () => false })).resolves.toEqual([])
  })
})

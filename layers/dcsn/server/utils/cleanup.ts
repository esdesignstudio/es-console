// 每日清理（排程任務 cleanup:dcsn 呼叫）：上傳區過期檔案與紀錄、過期的 OAuth 資料、超過保留天數的內容快照。
// 每一步各自獨立，某一步失敗不會讓其他步驟停下來。schema 備份的保留清理在 Task 12 補（SchemaBackup 還不存在）。
import type { DropFiles, DropRepo } from './media'

const DAY = 86_400_000

export interface TokenCutoffs {
  /** access token 過期早於這個時間就刪。 */
  accessExpiredBefore: Date
  /** refresh token 過期早於這個時間就刪。 */
  refreshExpiredBefore: Date
  /** refresh token 被撤銷早於這個時間就刪。 */
  refreshRevokedBefore: Date
}

export interface CleanupStore {
  deleteExpiredOauthRequests(now: Date): Promise<number>
  deleteExpiredOauthCodes(now: Date): Promise<number>
  deleteStaleTokens(cutoffs: TokenCutoffs): Promise<number>
  deleteSnapshotsBefore(cutoff: Date): Promise<number>
}

export interface CleanupSummary {
  drops: number
  requests: number
  codes: number
  tokens: number
  snapshots: number
  /** 失敗的步驟數（或沒刪成功的上傳區紀錄數）。 */
  failed: number
}

export async function runDcsnCleanup(
  d: { drops: DropRepo, files: DropFiles, store: CleanupStore },
  now: Date,
  retentionDays: number,
): Promise<CleanupSummary> {
  const out: CleanupSummary = { drops: 0, requests: 0, codes: 0, tokens: 0, snapshots: 0, failed: 0 }
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn() } catch (e) {
      out.failed++
      console.error('[cleanup:dcsn] 步驟失敗', name, (e as Error | null)?.name ?? 'unknown')
    }
  }

  await step('drops', async () => {
    for (const drop of await d.drops.listExpired(now)) {
      try {
        await d.files.remove(drop.path) // 先刪檔案再刪紀錄；檔案本來就不在不算錯，也不能擋住其他紀錄
        await d.drops.remove(drop.id)
        out.drops++
      } catch (e) {
        out.failed++
        console.error('[cleanup:dcsn] 上傳區項目刪除失敗', (e as Error | null)?.name ?? 'unknown')
      }
    }
  })
  await step('oauth-requests', async () => { out.requests = await d.store.deleteExpiredOauthRequests(now) })
  await step('oauth-codes', async () => { out.codes = await d.store.deleteExpiredOauthCodes(now) })
  await step('oauth-tokens', async () => {
    out.tokens = await d.store.deleteStaleTokens({
      accessExpiredBefore: new Date(now.getTime() - DAY),
      refreshExpiredBefore: new Date(now.getTime() - 30 * DAY),
      refreshRevokedBefore: new Date(now.getTime() - 30 * DAY),
    })
  })
  await step('snapshots', async () => {
    // 寫入失敗或重試留下的孤兒快照（afterVersion 是 null）一樣只看年齡
    out.snapshots = await d.store.deleteSnapshotsBefore(new Date(now.getTime() - retentionDays * DAY))
  })
  return out
}

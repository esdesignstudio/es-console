// 每日清理（排程任務 cleanup:dcsn 呼叫）：上傳區過期檔案與紀錄、過期的 OAuth 資料、超過保留天數的內容快照與 schema 備份、
// 沒執行就過期的 schema 計畫（執行過的計畫保留到保留天數）。每一步各自獨立，某一步失敗不會讓其他步驟停下來。
import type { SchemaPlanStatus } from '../../shared/types'
import type { DropFiles, DropRepo } from './media'

/** 沒有執行過的計畫狀態：過期（expiresAt）就刪。其他狀態（執行中、已執行、執行失敗）保留到保留天數。 */
export const UNEXECUTED_PLAN_STATUSES: SchemaPlanStatus[] = ['proposed', 'approved', 'rejected']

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
  deleteSchemaBackupsBefore(cutoff: Date): Promise<number>
  /** 沒執行的計畫 expiresAt 早於 unexecutedExpiredBefore 就刪；其他計畫 createdAt 早於 finishedBefore 才刪。 */
  deleteStaleSchemaPlans(cutoffs: { unexecutedExpiredBefore: Date, finishedBefore: Date }): Promise<number>
}

export interface CleanupSummary {
  drops: number
  requests: number
  codes: number
  tokens: number
  snapshots: number
  schemaBackups: number
  schemaPlans: number
  /** 失敗的步驟數（或沒刪成功的上傳區紀錄數）。 */
  failed: number
}

export async function runDcsnCleanup(
  d: { drops: DropRepo, files: DropFiles, store: CleanupStore },
  now: Date,
  retentionDays: number,
): Promise<CleanupSummary> {
  const out: CleanupSummary = { drops: 0, requests: 0, codes: 0, tokens: 0, snapshots: 0, schemaBackups: 0, schemaPlans: 0, failed: 0 }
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
  await step('schema-backups', async () => {
    out.schemaBackups = await d.store.deleteSchemaBackupsBefore(new Date(now.getTime() - retentionDays * DAY))
  })
  await step('schema-plans', async () => {
    out.schemaPlans = await d.store.deleteStaleSchemaPlans({ unexecutedExpiredBefore: now, finishedBefore: new Date(now.getTime() - retentionDays * DAY) })
  })
  return out
}

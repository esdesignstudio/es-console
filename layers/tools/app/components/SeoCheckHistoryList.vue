<template>
  <div class="seo-history">
    <div v-if="isLoading" class="seo-history-loading">載入中...</div>
    <div v-else-if="loadError" class="seo-history-empty">載入失敗</div>
    <div v-else-if="historyItems.length === 0" class="seo-history-empty">尚無歷史記錄</div>

    <div v-else class="seo-table-scroll">
      <table class="seo-table">
        <thead>
          <tr>
            <th>網址</th>
            <th>檢查時間</th>
            <th>頁數</th>
            <th>執行者</th>
            <th>Fail 摘要</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="item in historyItems" :key="item._id">
            <td class="seo-url-cell">{{ item.targetUrl }}</td>
            <td>{{ formatDate(item.createdAt) }}</td>
            <td>{{ item.totalPages }}</td>
            <td>{{ item.checkedByName }}</td>
            <td>{{ failSummary(item.ruleSummary) }}</td>
            <td>
              <div class="seo-history-actions">
                <UButton size="sm" variant="outline" color="neutral" icon="lucide:eye" @click="viewRecord(item._id)">
                  查看
                </UButton>
                <UButton size="sm" variant="outline" color="error" icon="lucide:trash-2" @click="askDelete(item)">
                  刪除
                </UButton>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="!isLoading && pagination.totalPages > 1" class="pagination">
      <UButton
        variant="outline"
        color="neutral"
        size="sm"
        icon="lucide:chevron-left"
        :disabled="!pagination.hasPrevPage"
        @click="fetchHistory(pagination.page - 1)"
      >
        上一頁
      </UButton>
      <span class="pagination-info">
        第 {{ pagination.page }} / {{ pagination.totalPages }} 頁（共 {{ pagination.total }} 筆）
      </span>
      <UButton
        variant="outline"
        color="neutral"
        size="sm"
        trailing-icon="lucide:chevron-right"
        :disabled="!pagination.hasNextPage"
        @click="fetchHistory(pagination.page + 1)"
      >
        下一頁
      </UButton>
    </div>

    <UModal :open="showViewModal" title="檢查報告詳情" :ui="{ content: 'max-w-5xl' }" @update:open="showViewModal = $event">
      <template #body>
        <SeoCheckReport v-if="viewingReport" :report="viewingReport" />
      </template>
    </UModal>

    <UModal :open="showDeleteConfirm" title="確認刪除" :ui="{ content: 'max-w-md' }" @update:open="showDeleteConfirm = $event">
      <template #body>
        <p class="confirm-text">確定要刪除「{{ deletingItem?.targetUrl }}」這筆檢查記錄嗎？此操作無法復原。</p>
      </template>
      <template #footer>
        <div class="modal-footer">
          <UButton variant="outline" color="neutral" @click="() => { showDeleteConfirm = false }">取消</UButton>
          <UButton color="error" @click="confirmDelete">刪除</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>

<script setup lang="ts">
import type { SeoReport, PageRuleResults } from '../../shared/seoCheck'

interface HistorySummary {
  _id: string
  targetUrl: string
  checkedByName: string
  totalPages: number
  robotsOk: boolean
  ruleSummary: Record<keyof PageRuleResults, number>
  createdAt: string
}

interface Pagination {
  page: number
  limit: number
  total: number
  totalPages: number
  hasNextPage: boolean
  hasPrevPage: boolean
}

const toast = useToast()

const historyItems = ref<HistorySummary[]>([])
const isLoading = ref(false)
const loadError = ref(false)
const pagination = ref<Pagination>({
  page: 1, limit: 20, total: 0, totalPages: 0, hasNextPage: false, hasPrevPage: false,
})

async function fetchHistory(page = 1) {
  isLoading.value = true
  loadError.value = false
  try {
    const res = await $fetch<{ success: boolean; data: { history: HistorySummary[]; pagination: Pagination } }>(
      '/api/tools/seo-check/history',
      { query: { page } },
    )
    historyItems.value = res.data.history
    pagination.value = res.data.pagination
  } catch (e: any) {
    loadError.value = true
    toast.add({ title: '載入歷史記錄失敗', description: e?.data?.message, color: 'error' })
  } finally {
    isLoading.value = false
  }
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function failSummary(ruleSummary: Record<string, number>): string {
  const failCount = Object.values(ruleSummary).filter((n) => n > 0).length
  return failCount === 0 ? '全部通過' : `${failCount} 項規則有 fail`
}

const showViewModal = ref(false)
const viewingReport = ref<SeoReport | null>(null)

async function viewRecord(id: string) {
  try {
    const res = await $fetch<{ success: boolean; data: { report: SeoReport } }>(
      `/api/tools/seo-check/history/${id}`,
    )
    viewingReport.value = res.data.report
    showViewModal.value = true
  } catch (e: any) {
    toast.add({ title: '載入檢查報告失敗', description: e?.data?.message, color: 'error' })
  }
}

const showDeleteConfirm = ref(false)
const deletingItem = ref<HistorySummary | null>(null)

function askDelete(item: HistorySummary) {
  deletingItem.value = item
  showDeleteConfirm.value = true
}

async function confirmDelete() {
  if (!deletingItem.value?._id) return
  try {
    await $fetch(`/api/tools/seo-check/history/${deletingItem.value._id}`, { method: 'DELETE' })
    const currentPage = pagination.value.page
    await fetchHistory(currentPage)
    // Deleting the last item on a page beyond page 1 can leave that page empty
    // even though earlier pages still have data — step back one page in that case.
    if (historyItems.value.length === 0 && currentPage > 1) {
      await fetchHistory(currentPage - 1)
    }
    toast.add({ title: '已刪除', color: 'success' })
  } catch (e: any) {
    toast.add({ title: '刪除失敗', description: e?.data?.message, color: 'error' })
  }
  deletingItem.value = null
  showDeleteConfirm.value = false
}

onMounted(() => fetchHistory())

defineExpose({ refresh: () => fetchHistory(pagination.value.page) })
</script>

<style scoped>
.seo-history {
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-4);
}

.seo-history-loading,
.seo-history-empty {
  padding: var(--sc-space-6);
  text-align: center;
  color: var(--sc-text-3);
  font-size: var(--sc-fs-sm);
}

.seo-table-scroll {
  overflow-x: auto;
}

.seo-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--sc-fs-base);
}

.seo-table th,
.seo-table td {
  border: 1px solid var(--sc-border);
  padding: var(--sc-space-2) var(--sc-space-3);
  text-align: left;
}

.seo-url-cell {
  word-break: break-all;
  max-width: 20rem;
}

.seo-history-actions {
  display: flex;
  gap: var(--sc-space-2);
}

.pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sc-space-3);
  padding: var(--sc-space-4);
  border-top: 1px solid var(--sc-border);
}

.pagination-info {
  font-size: var(--sc-fs-sm);
  color: var(--sc-text-3);
}

.confirm-text {
  font-size: var(--sc-fs-md);
  color: var(--sc-text);
}

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--sc-space-2);
}
</style>

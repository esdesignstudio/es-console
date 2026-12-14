<!-- 臘腸狗 MCP › 備份與還原：內容快照（AI 寫入前自動存的）與 schema 備份 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">備份與還原</h1>
      </div>
      <div class="flex gap-2">
        <UButton label="內容快照" :variant="tab === 'content' ? 'solid' : 'outline'" :color="tab === 'content' ? 'primary' : 'neutral'" @click="setTab('content')" />
        <UButton label="schema 備份" :variant="tab === 'schema' ? 'solid' : 'outline'" :color="tab === 'schema' ? 'primary' : 'neutral'" @click="setTab('schema')" />
      </div>
    </div>

    <template v-if="tab === 'content'">
      <p class="sc-soft">AI 每次寫入、發布、新增之前，會先存一份寫入前的內容。還原只會寫回草稿，不會自動發布；「還原並發布」才會直接上線。還原前會先存目前的內容，所以還原本身也能再還原。</p>
      <div class="sc-table-wrap">
        <table class="sc-table">
          <thead>
            <tr>
              <th>時間</th><th>站台</th><th>對象</th><th>動作</th><th>人</th><th>是否已還原</th><th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in snaps" :key="s.id">
              <td class="sc-nowrap">{{ timeText(s.createdAt) }}</td>
              <td class="sc-nowrap">{{ s.siteName || s.siteKey || '（站台已不存在）' }}</td>
              <td>
                <span class="sc-code">{{ targetText(s) }}</span>
              </td>
              <td class="sc-nowrap"><span class="sc-badge" :class="ACTION[s.action].badge">{{ ACTION[s.action].label }}</span></td>
              <td class="sc-nowrap">{{ s.actorName || '—' }}</td>
              <td class="sc-nowrap">
                <template v-if="s.restored">
                  <span class="sc-badge sc-badge-brand">已還原</span>
                  <span class="sc-soft"> {{ s.restoredByName }} {{ s.restoredAt ? timeText(s.restoredAt) : '' }}</span>
                </template>
                <span v-else class="sc-soft">否</span>
              </td>
              <td class="text-right sc-nowrap">
                <div class="flex justify-end gap-2">
                  <UButton size="sm" variant="outline" color="neutral" label="查看" :disabled="!!busy" @click="view(s)" />
                  <template v-if="s.action !== 'create'">
                    <span v-if="s.action === 'publish'" class="sc-soft">還原到發布前的上線版本</span>
                    <UButton size="sm" variant="outline" color="neutral" label="還原" :loading="busy === s.id + ':draft'" :disabled="!!busy" @click="restore(s, false)" />
                    <UButton size="sm" variant="outline" color="warning" label="還原並發布" :loading="busy === s.id + ':publish'" :disabled="!!busy" @click="restore(s, true)" />
                  </template>
                  <span v-else class="sc-soft">AI 新增的，要刪除請到後台</span>
                </div>
              </td>
            </tr>
            <tr v-if="!snapsLoading && !snaps.length">
              <td colspan="7" class="py-8 text-center sc-soft">還沒有內容快照</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="page > 1 || hasMore" class="flex items-center gap-2">
        <UButton size="sm" variant="outline" color="neutral" label="上一頁" :disabled="page <= 1 || snapsLoading" @click="loadSnaps(page - 1)" />
        <span class="sc-soft">第 {{ page }} 頁</span>
        <UButton size="sm" variant="outline" color="neutral" label="下一頁" :disabled="!hasMore || snapsLoading" @click="loadSnaps(page + 1)" />
      </div>
    </template>

    <template v-else>
      <p class="sc-soft">schema 改動計畫執行前，console 會先備份當時的 schema。還原前會再備份一次目前的 schema。</p>
      <div class="sc-table-wrap">
        <table class="sc-table">
          <thead>
            <tr><th>時間</th><th>站台</th><th>對象</th><th>原因</th><th>人</th><th /></tr>
          </thead>
          <tbody>
            <tr v-for="b in backups" :key="b.id">
              <td class="sc-nowrap">{{ timeText(b.createdAt) }}</td>
              <td class="sc-nowrap">{{ b.siteName || b.siteKey || '（站台已不存在）' }}</td>
              <td><span class="sc-code">{{ KIND[b.kind] }} / {{ b.contentId }}</span></td>
              <td class="sc-nowrap">{{ b.reason }}</td>
              <td class="sc-nowrap">{{ b.actorName || '—' }}</td>
              <td class="text-right">
                <UButton
                  v-if="b.kind !== 'category'" size="sm" variant="outline" color="warning" label="還原" :loading="busy === b.id" :disabled="!!busy"
                  @click="restoreBackup(b)"
                />
              </td>
            </tr>
            <tr v-if="!backupsLoading && !backups.length">
              <td colspan="6" class="py-8 text-center sc-soft">還沒有 schema 備份</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <UModal v-model:open="viewOpen" title="快照內容" :ui="{ content: 'max-w-4xl' }">
      <template #body>
        <p v-if="viewing" class="sc-soft mb-2">{{ targetText(viewing) }}（寫入前）</p>
        <pre class="sc-code backups-json">{{ viewing ? json(viewing.before) : '' }}</pre>
      </template>
    </UModal>

    <UModal v-model:open="diffOpen" title="內容在快照之後有變動" :ui="{ content: 'max-w-6xl' }">
      <template #body>
        <p class="sc-soft mb-3">這一筆在快照之後又被改過（或無法確認有沒有被改過）。還原會用右邊的內容取代左邊，確定要還原嗎？</p>
        <div class="backups-diff">
          <div>
            <p class="sc-name-main">目前的內容</p>
            <pre class="sc-code backups-json">{{ json(diff?.current) }}</pre>
          </div>
          <div>
            <p class="sc-name-main">快照的內容（要還原成這個）</p>
            <pre class="sc-code backups-json">{{ json(diff?.snapshot) }}</pre>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton label="取消" variant="outline" color="neutral" @click="closeDiff" />
          <UButton label="仍要還原" color="warning" :loading="!!busy" @click="confirmChanged" />
        </div>
      </template>
    </UModal>
  </div>
</template>

<script setup lang="ts">
import type { SchemaBackupView, SnapshotListItem, SnapshotRestoreDiff } from '../../../shared/types'

const ACTION: Record<SnapshotListItem['action'], { label: string, badge: string }> = {
  write: { label: '寫入草稿', badge: 'sc-badge-sky' },
  publish: { label: '發布', badge: 'sc-badge-amber' },
  create: { label: '新增', badge: 'sc-badge-neutral' },
}
const KIND: Record<SchemaBackupView['kind'], string> = { single: '單頁', collection: '集合', category: '分類' }

const svc = useDcsn()
const toast = useToast()
const { confirm } = useConfirm()
const tab = ref<'content' | 'schema'>('content')
const busy = ref('')
function setTab(t: 'content' | 'schema') { tab.value = t }

const timeText = (iso: string) =>
  new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
const targetText = (s: SnapshotListItem) => `${s.kind === 'single' ? '單頁' : '集合'} ${s.contentId}${s.itemId ? ` / ${s.itemId}` : ''}（${s.lang}）`
const json = (v: unknown) => JSON.stringify(v ?? null, null, 2)

// ---- 內容快照 ----
const snaps = ref<SnapshotListItem[]>([])
const snapsLoading = ref(true)
const page = ref(1)
const hasMore = ref(false)

async function loadSnaps(p = page.value) {
  snapsLoading.value = true
  try {
    const r = await svc.listSnapshots(p)
    snaps.value = r.items
    page.value = r.page
    hasMore.value = r.hasMore
  }
  catch { /* useApi 已顯示錯誤 */ }
  finally { snapsLoading.value = false }
}

const viewOpen = ref(false)
const viewing = ref<(SnapshotListItem & { before: unknown }) | null>(null)
async function view(s: SnapshotListItem) {
  try {
    viewing.value = await svc.getSnapshot(s.id)
    viewOpen.value = true
  }
  catch { /* 已提示 */ }
}

const diffOpen = ref(false)
const diff = ref<SnapshotRestoreDiff | null>(null)
const pending = ref<{ snap: SnapshotListItem, publish: boolean } | null>(null)

async function runRestore(snap: SnapshotListItem, publish: boolean, confirmChangedFlag: boolean) {
  busy.value = `${snap.id}:${publish ? 'publish' : 'draft'}`
  try {
    const r = await svc.restoreSnapshot(snap.id, { publish, ...(confirmChangedFlag ? { confirmChanged: true } : {}) })
    if (r.status === 'needs_confirm') {
      diff.value = r.diff
      pending.value = { snap, publish }
      diffOpen.value = true
      return
    }
    diffOpen.value = false
    toast.add({ title: publish ? '已還原並發布' : '已還原成草稿（尚未發布）', color: 'success' })
    await loadSnaps()
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}

async function restore(snap: SnapshotListItem, publish: boolean) {
  if (publish) {
    const ok = await confirm({ title: '還原並發布？', message: `「${targetText(snap)}」會用這份快照的內容直接發布，前台馬上看得到。`, confirmText: '還原並發布', color: 'warning' })
    if (!ok) return
  }
  await runRestore(snap, publish, false)
}

function closeDiff() { diffOpen.value = false }

async function confirmChanged() {
  if (pending.value) await runRestore(pending.value.snap, pending.value.publish, true)
}

// ---- schema 備份 ----
const backups = ref<SchemaBackupView[]>([])
const backupsLoading = ref(true)

async function loadBackups() {
  backupsLoading.value = true
  try { backups.value = await svc.listSchemaBackups() }
  catch { /* 已提示 */ }
  finally { backupsLoading.value = false }
}

async function restoreBackup(b: SchemaBackupView) {
  const ok = await confirm({
    title: '用這份備份還原 schema？',
    message: `「${b.siteName || b.siteKey}」${KIND[b.kind]} ${b.contentId} 的 schema 會換回 ${timeText(b.createdAt)} 的版本（還原前會先備份目前的）。`,
    confirmText: '還原', color: 'warning',
  })
  if (!ok) return
  busy.value = b.id
  try {
    await svc.restoreSchemaBackup(b.id)
    toast.add({ title: '已還原 schema', color: 'success' })
    await loadBackups()
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}

onMounted(() => { loadSnaps(1); loadBackups() })
</script>

<style scoped>
.backups-json { max-height: 60vh; overflow: auto; white-space: pre-wrap; word-break: break-all; }
.backups-diff { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
</style>

<!-- 網站監測 › 監控項目：新增、修改、停用、刪除。登入的人都能改，會留操作紀錄。 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">監控項目</h1>
        <span class="sc-soft">{{ loading || failed ? '' : `共 ${sites.length} 個` }}</span>
      </div>
      <div class="sc-page-head-actions">
        <UButton icon="i-lucide-plus" label="新增監控項目" @click="openForm()" />
      </div>
    </div>

    <div class="sc-table-wrap">
      <table class="sc-table">
        <thead>
          <tr><th>名稱</th><th>網址</th><th>分類</th><th class="sc-nowrap">客戶／專案</th><th>啟用</th><th aria-label="操作" /></tr>
        </thead>
        <tbody>
          <tr v-for="s in sites" :key="s.id" :class="{ 'is-off': !s.enabled }">
            <td>
              <span class="name">
                <span class="dot" :class="`dot-${s.enabled ? statusOf(s) : 'unknown'}`" :title="s.enabled ? STATUS_LABELS[statusOf(s)] : '已停用'" />
                <span>
                  <span class="sc-name-main">{{ s.name }}</span>
                  <span v-if="s.notes" class="notes">{{ s.notes }}</span>
                </span>
              </span>
            </td>
            <td><a class="url" :href="s.url" target="_blank" rel="noopener">{{ s.url }}</a></td>
            <td class="sc-nowrap"><span class="sc-badge sc-badge-neutral">{{ CATEGORY_LABELS[s.category] }}</span></td>
            <td class="sc-soft refs">{{ [s.customer?.name, s.project?.name].filter(Boolean).join(' · ') || '—' }}</td>
            <td><USwitch :model-value="s.enabled" :disabled="busy === s.id" :aria-label="`啟用 ${s.name}`" @update:model-value="v => toggle(s, v)" /></td>
            <td>
              <div class="sc-row-actions">
                <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-pencil" :aria-label="`編輯 ${s.name}`" @click="openForm(s)" />
                <UButton size="xs" variant="ghost" color="error" icon="i-lucide-trash-2" :aria-label="`刪除 ${s.name}`" :disabled="busy === s.id" @click="remove(s)" />
              </div>
            </td>
          </tr>
          <tr v-if="!loading && !sites.length"><td colspan="6" class="py-8 text-center sc-soft">
            <template v-if="failed">讀取失敗 <UButton size="xs" variant="outline" color="neutral" label="重試" class="ml-2" @click="load" /></template>
            <template v-else>還沒有監控項目</template>
          </td></tr>
        </tbody>
      </table>
    </div>

    <UModal v-model:open="formOpen" :title="editing ? '編輯監控項目' : '新增監控項目'">
      <template #body>
        <form id="monitorSiteForm" class="grid gap-4" autocomplete="off" @submit.prevent="save">
          <UFormField label="名稱" required><UInput v-model="form.name" maxlength="200" placeholder="例如：北流活動網站" class="w-full" /></UFormField>
          <UFormField label="網址" required><UInput v-model="form.url" type="url" placeholder="https://example.com" class="w-full" /></UFormField>
          <UFormField label="分類"><USelect v-model="form.category" :items="categories" value-key="value" class="w-full" /></UFormField>
          <UFormField v-if="form.category === 'project'" label="關聯專案" hint="選填" :help="namesHelp">
            <USelectMenu v-model="form.projectId" :items="options.projects" value-key="value" :loading="namesLoading" :search-input="{ placeholder: '搜尋專案…' }" placeholder="選擇專案" class="w-full" />
          </UFormField>
          <UFormField v-if="form.category === 'customer'" label="關聯客戶" hint="選填" :help="namesHelp">
            <USelectMenu v-model="form.customerId" :items="options.customers" value-key="value" :loading="namesLoading" :search-input="{ placeholder: '搜尋客戶…' }" placeholder="選擇客戶" class="w-full" />
          </UFormField>
          <UFormField label="備註" hint="選填"><UInput v-model="form.notes" maxlength="2000" class="w-full" /></UFormField>
          <UCheckbox v-model="form.enabled" label="啟用監控（每小時自動檢查）" />
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton variant="ghost" color="neutral" label="取消" @click="() => { formOpen = false }" />
          <UButton type="submit" form="monitorSiteForm" :label="editing ? '儲存' : '新增'" :loading="saving" :disabled="!canSave || saving" />
        </div>
      </template>
    </UModal>
  </div>
</template>

<script setup lang="ts">
import { CATEGORY_LABELS, MONITOR_CATEGORIES, type MonitorCategory, type MonitorDirectoryResponse, type MonitorSiteInput, type MonitorSiteView, type MonitorSitesResponse } from '../../../shared/types'
import { STATUS_LABELS, statusOf } from '../../utils/monitorView'

const NONE = 'none'
const api = useApi()
const toast = useToast()
const { confirm } = useConfirm()
const sites = ref<MonitorSiteView[]>([])
const loading = ref(true)
const failed = ref(false)
const busy = ref('')
const formOpen = ref(false)
const saving = ref(false)
const editing = ref<MonitorSiteView | null>(null)
const names = ref<MonitorDirectoryResponse | null>(null)
const namesLoading = ref(false)
const form = reactive({ name: '', url: '', category: 'other' as MonitorCategory, projectId: NONE, customerId: NONE, notes: '', enabled: true })

const categories = MONITOR_CATEGORIES.map(value => ({ value, label: CATEGORY_LABELS[value] }))
const canSave = computed(() => !!form.name.trim() && /^https?:\/\/./i.test(form.url.trim()))
const namesHelp = computed(() => (names.value && !names.value.fresh ? '讀不到 Studio Core，這是上次的名單' : undefined))
// 目前選的客戶或專案不在名單裡（已刪除或讀不到）也要留著，不然一存就把關聯清掉
const options = computed(() => {
  const build = (list: { id: string; name: string }[], current: string) => [
    { value: NONE, label: '不關聯' },
    ...list.map(x => ({ value: x.id, label: x.name })),
    ...(current !== NONE && !list.some(x => x.id === current) ? [{ value: current, label: '目前的關聯（找不到名稱）' }] : []),
  ]
  return { projects: build(names.value?.projects ?? [], form.projectId), customers: build(names.value?.customers ?? [], form.customerId) }
})

async function load() {
  try {
    sites.value = (await api<MonitorSitesResponse>('/api/monitor/sites')).sites
    failed.value = false
  }
  catch { failed.value = true }
  finally { loading.value = false }
}

async function openForm(s?: MonitorSiteView) {
  editing.value = s ?? null
  Object.assign(form, s
    ? { name: s.name, url: s.url, category: s.category, projectId: s.projectId ?? NONE, customerId: s.customerId ?? NONE, notes: s.notes, enabled: s.enabled }
    : { name: '', url: '', category: 'other', projectId: NONE, customerId: NONE, notes: '', enabled: true })
  formOpen.value = true
  namesLoading.value = true
  try { names.value = await api<MonitorDirectoryResponse>('/api/monitor/directory') }
  catch { /* 已提示 */ }
  finally { namesLoading.value = false }
}

async function save() {
  if (!canSave.value || saving.value) return
  saving.value = true
  const ref = (category: MonitorCategory, v: string) => (form.category === category && v !== NONE ? v : null)
  const body: MonitorSiteInput = { ...form, name: form.name.trim(), url: form.url.trim(), projectId: ref('project', form.projectId), customerId: ref('customer', form.customerId) }
  try {
    if (editing.value) await api(`/api/monitor/sites/${editing.value.id}`, { method: 'PUT', body })
    else await api('/api/monitor/sites', { method: 'POST', body })
    toast.add({ title: editing.value ? '已更新' : '已新增', color: 'success' })
    formOpen.value = false
    await load()
  }
  catch { /* 已提示 */ }
  finally { saving.value = false }
}

async function toggle(s: MonitorSiteView, enabled: boolean) {
  busy.value = s.id
  try {
    await api(`/api/monitor/sites/${s.id}`, { method: 'PUT', body: { enabled } satisfies Partial<MonitorSiteInput> })
    s.enabled = enabled
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}

async function remove(s: MonitorSiteView) {
  if (!await confirm({ title: `刪除「${s.name}」？`, message: '檢查紀錄會一起刪除，無法復原。', confirmText: '刪除', color: 'error' })) return
  busy.value = s.id
  try {
    await api(`/api/monitor/sites/${s.id}`, { method: 'DELETE' })
    toast.add({ title: '已刪除', color: 'success' })
    await load()
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}

onMounted(load)
useHead({ title: '監控項目 - ES Console' })
</script>

<style scoped>
.name { display: flex; align-items: center; gap: var(--sc-space-3); min-width: 10rem; }
.notes { display: block; font-size: var(--sc-fs-xs); color: var(--sc-text-3); }
.dot { width: 0.625rem; height: 0.625rem; border-radius: 50%; background: var(--sc-text-4); flex-shrink: 0; }
.dot-up { background: var(--color-brand-500); }
.dot-warning { background: var(--sc-amber); }
.dot-down { background: var(--sc-rose); }
.url { display: inline-block; min-width: 14rem; font-family: var(--font-mono), ui-monospace, monospace; font-size: var(--sc-fs-xs); color: var(--sc-text-2); overflow-wrap: anywhere; }
.url:hover { color: var(--color-brand-700); }
.refs { min-width: 8rem; }
.is-off td:not(:nth-last-child(-n+2)) { opacity: 0.55; }
</style>

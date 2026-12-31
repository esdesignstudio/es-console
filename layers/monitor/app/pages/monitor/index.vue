<!-- 網站監測 › 狀態：啟用中的網站，有問題的排前面。每 5 分鐘自動更新。 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left head-left">
        <h1 class="sc-page-title">網站監測</h1>
        <p v-if="sites.length" class="summary"><component :is="Summary" /></p>
      </div>
      <div class="sc-page-head-actions">
        <UButton v-if="sites.length" variant="outline" color="neutral" icon="i-lucide-maximize" label="全螢幕" @click="() => { fullscreen = true }" />
      </div>
    </div>

    <UAlert v-if="notice" color="warning" variant="soft" icon="i-lucide-triangle-alert" :title="notice" :actions="noticeActions" />

    <p v-if="loading" class="sc-soft empty">載入中…</p>
    <div v-else-if="!sites.length && !notice" class="empty">
      <p class="sc-soft">還沒有啟用中的監控項目</p>
      <UButton to="/monitor/sites" variant="outline" color="neutral" label="前往監控項目" />
    </div>
    <div v-else class="health-grid">
      <MonitorCard v-for="s in sites" :key="s.id" :site="s" :now="now" :checking="checking.has(s.id)" :studio-core-url="studioCoreUrl" @open="openDetail(s.id)" @check="check(s.id)" />
    </div>

    <MonitorFullscreen v-if="fullscreen" :detail-open="detailOpen" @close="() => { fullscreen = false }">
      <template #summary><component :is="Summary" /></template>
      <template #notice><UAlert v-if="notice" color="warning" variant="soft" icon="i-lucide-triangle-alert" :title="notice" :actions="noticeActions" /></template>
      <MonitorCard v-for="s in sites" :key="s.id" :site="s" :now="now" :checking="checking.has(s.id)" :studio-core-url="studioCoreUrl" @open="openDetail(s.id)" @check="check(s.id)" />
    </MonitorFullscreen>

    <USlideover v-model:open="detailOpen" title="網站詳情" :ui="{ overlay: 'z-[60]', content: 'z-[60] w-full max-w-xl' }">
      <template #body>
        <MonitorDetail v-if="detail" :site="detail" :now="now" :checking="checking.has(detail.id)" @check="check(detail.id)" />
      </template>
    </USlideover>
  </div>
</template>

<script setup lang="ts">
import type { MonitorSiteView, MonitorSitesResponse } from '../../../shared/types'
import { countStatuses, shortTime, sortSites } from '../../utils/monitorView'

const REFRESH_MS = 5 * 60_000
const api = useApi()
const all = ref<MonitorSiteView[]>([])
const studioCoreUrl = ref('')
const loading = ref(true)
const now = ref(Date.now())
const updatedAt = ref(0)
const failure = ref<'' | 'login' | 'network'>('')
const checking = reactive(new Set<string>())
const fullscreen = ref(false)
const detailOpen = ref(false)
const detailId = ref('')

const sites = computed(() => sortSites(all.value.filter(s => s.enabled)))
const detail = computed(() => sites.value.find(s => s.id === detailId.value))

const Summary = () => {
  const c = countStatuses(sites.value)
  return [
    `${sites.value.length} 個監控中 · ${c.up} 正常 · `,
    h('span', { style: c.warning ? 'color: var(--sc-amber); font-weight: 500' : '' }, `${c.warning} 警告`),
    ' · ',
    h('span', { style: c.down ? 'color: var(--sc-rose); font-weight: 500' : '' }, `${c.down} 異常`),
    c.unknown ? ` · ${c.unknown} 未檢測` : '',
  ]
}

// 背景更新失敗不能靜靜停在舊畫面：掛在螢幕上的人會以為一切正常
const notice = computed(() => {
  if (!failure.value) return ''
  const since = updatedAt.value ? `，畫面停在 ${shortTime(updatedAt.value)}` : ''
  return failure.value === 'login' ? `登入已過期${since}` : `讀取失敗${since}，稍後會再試`
})
const noticeActions = computed(() => [failure.value === 'login'
  ? { label: '重新登入', onClick: () => { window.location.href = `/auth/sso/start?return=${encodeURIComponent('/monitor')}` } }
  : { label: '重試', onClick: () => { load() } }])

async function load() {
  try {
    const r = await $fetch<MonitorSitesResponse>('/api/monitor/sites')
    all.value = r.sites
    studioCoreUrl.value = r.studioCoreUrl
    updatedAt.value = Date.now()
    failure.value = ''
  }
  catch (e: any) { failure.value = e?.statusCode === 401 ? 'login' : 'network' }
  finally {
    now.value = Date.now()
    loading.value = false
  }
}

async function check(id: string) {
  if (checking.has(id)) return
  checking.add(id)
  try {
    const view = await api<MonitorSiteView>(`/api/monitor/sites/${id}/check`, { method: 'POST' })
    all.value = all.value.map(s => (s.id === id ? view : s))
    now.value = Date.now()
  }
  catch { /* useApi 已提示 */ }
  finally { checking.delete(id) }
}

function openDetail(id: string) {
  detailId.value = id
  detailOpen.value = true
}

// 瀏覽器會延後背景分頁的計時器，切回來時補抓一次
const onVisible = () => { if (document.visibilityState === 'visible') load() }
let poll: ReturnType<typeof setInterval> | undefined
let ticker: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  load()
  poll = setInterval(load, REFRESH_MS)
  ticker = setInterval(() => { now.value = Date.now() }, 60_000)
  document.addEventListener('visibilitychange', onVisible)
})
onBeforeUnmount(() => {
  clearInterval(poll)
  clearInterval(ticker)
  document.removeEventListener('visibilitychange', onVisible)
})
useHead({ title: '網站監測 - ES Console' })
</script>

<style scoped>
.head-left { flex-wrap: wrap; row-gap: 0; }
.summary { font-size: var(--sc-fs-sm); color: var(--sc-text-3); margin: 0; }
.empty { display: flex; flex-direction: column; align-items: center; gap: var(--sc-space-4); padding: 4rem 1rem; text-align: center; }
.health-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--sc-space-4); }
@media (max-width: 1400px) { .health-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 1100px) { .health-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 700px) { .health-grid { grid-template-columns: minmax(0, 1fr); } }
</style>

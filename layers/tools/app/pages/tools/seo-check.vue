<template>
  <div class="sc-page seo-check-page">
    <header class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">SEO 檢查工具</h1>
      </div>
    </header>

    <UTabs
      v-model="activeTab"
      :items="tabItems"
      variant="link"
      color="primary"
      :unmount-on-hide="false"
      class="seo-check-tabs"
    >
      <template #check>
        <section class="seo-input-card">
          <div class="seo-input-row">
            <UInput
              v-model="targetUrl"
              placeholder="https://example.com"
              class="seo-input"
              :disabled="running"
              @keyup.enter="startCheck"
            />
            <UButton
              icon="lucide:search-check"
              :loading="running"
              :disabled="!isValidUrl"
              @click="startCheck"
            >
              開始檢查
            </UButton>
          </div>
          <p v-if="urlError" class="seo-input-error">{{ urlError }}</p>
          <p v-else class="seo-input-hint">
            可輸入網站網址（自動偵測 sitemap 位置）或直接輸入 sitemap 檔案的精準路徑（需以 .xml 結尾）
          </p>
        </section>

        <section v-if="running || statusText" class="seo-progress-card">
          <div class="seo-progress-status">{{ statusText }}</div>
          <UProgress v-if="progressTotal > 0" :model-value="progressDone" :max="progressTotal" />
        </section>

        <SeoCheckReport v-if="report" :report="report" />
      </template>
      <template #history>
        <SeoCheckHistoryList ref="historyListRef" />
      </template>
    </UTabs>
  </div>
</template>

<script setup lang="ts">
// <SeoCheckReport>、<SeoCheckHistoryList> 由 Nuxt 從 layer 的 components/ 自動載入。
import type { SeoReport } from '../../../shared/seoCheck'

type TabId = 'check' | 'history'
const activeTab = ref<TabId>('check')
const tabItems = [
  { label: '檢查', icon: 'lucide:search-check', slot: 'check' as const, value: 'check' },
  { label: '歷史記錄', icon: 'lucide:history', slot: 'history' as const, value: 'history' },
]

const historyListRef = useTemplateRef<{ refresh: () => void }>('historyListRef')
watch(activeTab, (v) => {
  if (v === 'history') historyListRef.value?.refresh()
})

const toast = useToast()

const targetUrl = ref('')
const running = ref(false)
const statusText = ref('')
const progressDone = ref(0)
const progressTotal = ref(0)
const report = ref<SeoReport | null>(null)

const isValidUrl = computed(() => {
  try {
    const u = new URL(targetUrl.value.trim())
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
})

const urlError = computed(() =>
  targetUrl.value.trim() && !isValidUrl.value ? '請輸入完整的網址（需含 http:// 或 https://）' : ''
)

let source: EventSource | null = null

function closeSource() {
  source?.close()
  source = null
}

function startCheck() {
  if (!isValidUrl.value || running.value) return

  closeSource()
  report.value = null
  progressDone.value = 0
  progressTotal.value = 0
  running.value = true
  statusText.value = '開始檢查...'

  const es = new EventSource(`/api/tools/seo-check/stream?url=${encodeURIComponent(targetUrl.value.trim())}`)
  source = es

  es.addEventListener('sitemap', (e: MessageEvent) => {
    const data = JSON.parse(e.data)
    progressTotal.value = data.total
    const summary = data.truncated
      ? `讀取 sitemap 完成，共 ${data.sitemapTotal} 個網址，僅檢查前 ${data.total} 個`
      : `讀取 sitemap 完成，共 ${data.total} 個網址`
    statusText.value = `${summary}（來源：${data.sitemapUrl}）`
  })

  es.addEventListener('robots', () => {
    statusText.value = '檢查 robots.txt...'
  })

  es.addEventListener('progress', (e: MessageEvent) => {
    const data = JSON.parse(e.data)
    progressDone.value = data.done
    progressTotal.value = data.total
    statusText.value = `檢查頁面 ${data.done}/${data.total}...`
  })

  es.addEventListener('done', (e: MessageEvent) => {
    report.value = JSON.parse(e.data) as SeoReport
    statusText.value = '檢查完成'
    running.value = false
    closeSource()
  })

  es.addEventListener('fatal', (e: MessageEvent) => {
    const data = JSON.parse(e.data)
    toast.add({ title: '檢查失敗', description: data.message, color: 'error' })
    statusText.value = ''
    running.value = false
    closeSource()
  })

  es.onerror = () => {
    if (running.value) {
      // 還沒收到任何事件就斷：多半是伺服器拒絕（內網／本機位址不開放檢查）
      const neverStarted = statusText.value === '開始檢查...'
      toast.add(neverStarted
        ? { title: '無法開始檢查', description: '只能檢查公開網站，內網與本機位址不開放', color: 'error' }
        : { title: '連線中斷', description: '請重新嘗試檢查', color: 'error' })
      running.value = false
    }
    closeSource()
  }
}

onBeforeUnmount(() => closeSource())
</script>

<style scoped>
.seo-input-card,
.seo-progress-card {
  background: var(--sc-surface);
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius-lg);
  padding: var(--sc-space-4);
}

.seo-input-row {
  display: flex;
  gap: var(--sc-space-3);
}

.seo-input {
  flex: 1;
}

.seo-input-error {
  margin-top: var(--sc-space-2);
  font-size: var(--sc-fs-sm);
  color: var(--sc-rose);
}

.seo-input-hint {
  margin-top: var(--sc-space-2);
  font-size: var(--sc-fs-sm);
  color: var(--sc-text-3);
}

.seo-progress-status {
  font-size: var(--sc-fs-sm);
  color: var(--sc-text-2);
  margin-bottom: var(--sc-space-2);
}

.seo-check-tabs :deep([data-slot="content"]) {
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-6);
}
</style>

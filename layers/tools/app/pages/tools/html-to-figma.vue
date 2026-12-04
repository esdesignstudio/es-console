<!-- app/pages/tools/html-to-figma.vue -->
<template>
  <div class="sc-page h2f-page">
    <header class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">網頁轉 Figma</h1>
      </div>
    </header>

    <!-- 擷取結果區塊（擷取 tab 與歷史紀錄展開共用） -->
    <DefineResult v-slot="{ detail }">
      <div class="h2f-result">
        <div class="h2f-code-row">
          <div>
            <div class="h2f-label">匯入碼</div>
            <div class="h2f-code">{{ detail.importCode }}</div>
          </div>
          <UButton
            variant="outline"
            color="neutral"
            icon="lucide:copy"
            @click="copyText(detail.importCode, '已複製匯入碼')"
          >
            複製匯入碼
          </UButton>
        </div>

        <div class="h2f-shots">
          <button
            v-for="vp in viewportKeys.filter(v => detail.source !== 'upload' || detail.viewports?.[v.key])"
            :key="vp.key"
            type="button"
            class="h2f-shot"
            :disabled="!detail.viewports?.[vp.key]?.ok"
            @click="openShot(detail.id, vp.key, vp.label)"
          >
            <img
              v-if="detail.viewports?.[vp.key]?.ok"
              :src="shotUrl(detail.id, vp.key)"
              :alt="`${vp.label}截圖`"
              class="h2f-shot-img"
              loading="lazy"
            >
            <div v-else class="h2f-shot-empty">
              {{ detail.viewports?.[vp.key]?.error || '無截圖' }}
            </div>
            <div class="h2f-shot-meta">
              <span>{{ vp.label }}</span>
              <span v-if="detail.viewports?.[vp.key]">{{ detail.viewports[vp.key].nodeCount }} 個節點</span>
            </div>
          </button>
        </div>

        <div class="h2f-stats">
          <span>圖片 {{ detail.imageCount }} 張</span>
          <span :class="{ 'h2f-warn': detail.failedImageCount > 0 }">失敗 {{ detail.failedImageCount }} 張</span>
        </div>

        <div v-if="detail.fonts?.length" class="h2f-fonts">
          <div class="h2f-label">使用字型</div>
          <ul class="h2f-font-list">
            <li v-for="(f, i) in detail.fonts" :key="i" class="h2f-font">
              <span>{{ f.family }} {{ f.weight }}{{ f.style === 'italic' ? ' italic' : '' }}</span>
              <span class="sc-badge sc-badge-neutral">{{ fontSourceLabel[f.source] || f.source }}</span>
            </li>
          </ul>
        </div>
      </div>
    </DefineResult>

    <UTabs
      v-model="activeTab"
      :items="tabItems"
      variant="link"
      color="primary"
      :unmount-on-hide="false"
      class="h2f-tabs"
    >
      <template #capture>
        <section v-if="!captureEnabled" class="h2f-card h2f-disabled">
          <Icon name="lucide:circle-pause" class="h2f-disabled-icon" />
          <div>
            <div class="h2f-h2">網頁轉 Figma 尚未啟用</div>
            <p class="h2f-hint">管理員完成上線前的網路安全設定後才會開放擷取。歷史紀錄與 Figma 外掛仍可使用。</p>
          </div>
        </section>
        <template v-else>
          <div class="h2f-entry">
            <section class="h2f-card h2f-square">
              <div class="h2f-square-head">
                <Icon name="lucide:globe" class="h2f-square-icon" />
                <h2 class="h2f-h2">網址</h2>
              </div>
              <div class="h2f-square-body h2f-square-center">
                <UInput
                  v-model="targetUrl"
                  placeholder="https://example.com"
                  class="h2f-square-input"
                  :disabled="submitting || isActive"
                  @keyup.enter="startCapture"
                />
                <p v-if="urlError" class="h2f-error-text">{{ urlError }}</p>
                <p v-else class="h2f-hint">
                  會分別以桌機與手機寬度擷取版面。可以先離開，完成後在歷史紀錄找到。
                </p>
              </div>
              <div class="h2f-square-foot">
                <UButton
                  icon="lucide:camera"
                  :loading="submitting"
                  :disabled="!isValidUrl || isActive"
                  @click="startCapture"
                >
                  開始擷取
                </UButton>
              </div>
            </section>

            <section
              class="h2f-card h2f-square"
              @dragover.prevent="dragging = true"
              @dragleave.prevent="dragging = false"
              @drop.prevent="onDrop"
            >
              <div class="h2f-square-head">
                <Icon name="lucide:file-up" class="h2f-square-icon" />
                <h2 class="h2f-h2">上傳 HTML</h2>
              </div>
              <div class="h2f-square-body">
                <div
                  class="h2f-drop"
                  :class="{ 'h2f-drop-active': dragging, 'h2f-drop-fill': !groups.length, 'h2f-drop-compact': groups.length }"
                >
                  <Icon name="lucide:file-up" class="h2f-drop-icon" />
                  <div class="h2f-drop-text">把 HTML 檔拖到這裡，或</div>
                  <UButton variant="outline" color="neutral" icon="lucide:folder-open" :disabled="uploading || batchActive" @click="fileInput?.click()">
                    選擇檔案
                  </UButton>
                  <input
                    ref="fileInput"
                    type="file"
                    accept=".html,.htm"
                    multiple
                    class="h2f-file-input"
                    @change="onPick"
                  >
                  <p v-if="!groups.length" class="h2f-hint">最多 20 個檔案、每個 20MB、合計 100MB。檔名含「桌機 / 手機 / desktop / mobile」會自動配成同一頁。</p>
                </div>

                <div v-if="groups.length" class="h2f-groups">
                  <div v-for="(g, gi) in groups" :key="`${gi}:${g.label}`" class="h2f-group">
                    <div class="h2f-group-name">{{ g.label }}</div>
                    <div v-for="f in g.files" :key="f.file.index" class="h2f-file">
                      <span class="h2f-file-name">{{ f.file.fileName }}</span>
                      <span class="sc-badge sc-badge-neutral">{{ kindLabel[f.kind] }}</span>
                      <UButton
                        icon="lucide:x"
                        color="neutral"
                        variant="ghost"
                        size="sm"
                        aria-label="移除檔案"
                        :disabled="uploading || batchActive"
                        @click="removeFile(f.file.index)"
                      />
                    </div>
                  </div>
                </div>
                <p v-if="uploadError" class="h2f-error-text">{{ uploadError }}</p>
              </div>
              <div class="h2f-square-foot">
                <UButton
                  icon="lucide:camera"
                  :loading="uploading"
                  :disabled="!files.length || !!uploadError || batchActive"
                  @click="startUpload"
                >
                  開始擷取
                </UButton>
              </div>
            </section>
          </div>

          <section v-if="current" class="h2f-card">
            <div class="h2f-progress-head">
              <span class="h2f-progress-url">{{ current.url }}</span>
              <span class="sc-badge" :class="statusInfo(current.status).cls">{{ statusInfo(current.status).label }}</span>
            </div>

            <template v-if="current.status === 'queued' || current.status === 'running'">
              <div class="h2f-progress-text">{{ progressText }}</div>
              <UProgress :model-value="stepIndex" :max="steps.length" />
              <p class="h2f-hint">可以先離開，完成後在歷史紀錄找到。</p>
            </template>

            <div v-else-if="current.status === 'failed'" class="h2f-fail">
              <Icon name="lucide:circle-alert" />
              <span>{{ current.error || '擷取失敗' }}</span>
            </div>

            <ReuseResult v-else :detail="current" />
          </section>

          <section class="h2f-card h2f-prompt">
            <div>
              <div class="h2f-label">給 Claude 的提示</div>
              <p class="h2f-prompt-text">{{ promptText }}</p>
            </div>
            <UButton variant="outline" color="neutral" size="sm" icon="lucide:copy" @click="copyText(promptText, '已複製提示')">複製</UButton>
          </section>

          <section v-if="batch.length" class="h2f-card h2f-history">
            <div v-for="item in batch" :key="item.id" class="h2f-row">
              <div class="h2f-row-main" @click="item.open = !item.open">
                <Icon :name="item.open ? 'lucide:chevron-down' : 'lucide:chevron-right'" class="h2f-row-chevron" />
                <div class="h2f-row-info">
                  <div class="h2f-row-url">{{ item.label }}</div>
                  <div class="h2f-row-sub">{{ item.files.map(f => f.fileName).join('、') }}</div>
                </div>
                <span class="sc-badge" :class="statusInfo(item.detail.status).cls">{{ statusInfo(item.detail.status).label }}</span>
              </div>
              <div v-if="item.open" class="h2f-row-detail">
                <div v-if="item.stalled" class="h2f-fail">
                  <Icon name="lucide:circle-alert" />
                  <span>無法取得進度，請到歷史紀錄查看</span>
                </div>
                <template v-else-if="item.detail.status === 'queued' || item.detail.status === 'running'">
                  <div class="h2f-progress-text">{{ item.detail.progress?.message || stepLabel(item.detail.progress?.step) }}</div>
                  <UProgress :model-value="Math.max(steps.indexOf(item.detail.progress?.step || 'queued'), 0)" :max="steps.length" />
                </template>
                <div v-else-if="item.detail.status === 'failed'" class="h2f-fail">
                  <Icon name="lucide:circle-alert" />
                  <span>{{ item.detail.error || '擷取失敗' }}</span>
                </div>
                <ReuseResult v-else :detail="item.detail" />
              </div>
            </div>
          </section>
        </template>
      </template>

      <template #history>
        <section class="h2f-card h2f-history">
          <div v-if="historyLoading && !history.length" class="h2f-hint">載入中…</div>
          <div v-else-if="!history.length" class="h2f-hint">還沒有擷取紀錄</div>
          <div v-for="row in history" :key="row.id" class="h2f-row">
            <div class="h2f-row-main" @click="toggleRow(row)">
              <Icon :name="expandedId === row.id ? 'lucide:chevron-down' : 'lucide:chevron-right'" class="h2f-row-chevron" />
              <div class="h2f-row-info">
                <div class="h2f-row-url">
                  <template v-if="row.source === 'upload'">
                    {{ row.label }}
                    <span class="sc-badge sc-badge-neutral h2f-upload-badge">上傳</span>
                  </template>
                  <template v-else>{{ row.url }}</template>
                </div>
                <div class="h2f-row-sub">{{ formatTime(row.createdAt) }}</div>
              </div>
              <span class="sc-badge" :class="statusInfo(row.status).cls">{{ statusInfo(row.status).label }}</span>
              <span class="h2f-row-code">{{ row.importCode }}</span>
              <UButton
                icon="lucide:trash-2"
                color="error"
                variant="ghost"
                size="sm"
                aria-label="刪除"
                @click.stop="removeCapture(row)"
              />
            </div>
            <div v-if="expandedId === row.id" class="h2f-row-detail">
              <div v-if="row.status === 'failed'" class="h2f-fail">
                <Icon name="lucide:circle-alert" />
                <span>{{ row.error || '擷取失敗' }}</span>
              </div>
              <div v-else-if="row.status !== 'done'" class="h2f-hint">
                {{ stepLabel(row.progress?.step) }}，完成後會顯示結果。
              </div>
              <ReuseResult v-else :detail="row" />
            </div>
          </div>
          <div v-if="pagination.hasNextPage" class="h2f-more">
            <UButton variant="outline" color="neutral" size="sm" :loading="historyLoading" @click="loadMore">載入更多</UButton>
          </div>
        </section>
      </template>

      <template #plugin>
        <section class="h2f-card">
          <h2 class="h2f-h2">1. 下載並安裝外掛</h2>
          <!-- external：靜態檔不能走前端路由，否則第一次點會被 NuxtLink 導到 404 頁 -->
          <UButton to="/downloads/es-html-to-figma.zip" external download icon="lucide:download">
            下載外掛
          </UButton>
          <ol class="h2f-steps">
            <li>解壓縮下載的 zip</li>
            <li>開啟 Figma 桌面版</li>
            <li>Plugins → Development → Import plugin from manifest…</li>
            <li>選擇解壓後的 <code>manifest.json</code></li>
          </ol>
        </section>

        <section class="h2f-card">
          <h2 class="h2f-h2">2. 產生連結碼</h2>
          <p class="h2f-hint">在外掛內貼上連結碼，即可把外掛連到你的帳號。連結碼 10 分鐘內有效、只能使用一次。</p>
          <div class="h2f-link-row">
            <UButton icon="lucide:link" :loading="linking" @click="generateLinkCode">產生連結碼</UButton>
            <template v-if="linkCode">
              <template v-if="linkRemaining > 0">
                <span class="h2f-code">{{ linkCode }}</span>
                <UButton variant="outline" color="neutral" size="sm" icon="lucide:copy" @click="copyText(linkCode, '已複製連結碼')">複製</UButton>
                <span class="h2f-hint h2f-countdown">剩餘 {{ countdownText }}</span>
              </template>
              <span v-else class="h2f-error-text">連結碼已過期，請重新產生</span>
            </template>
          </div>
        </section>

        <section class="h2f-card">
          <h2 class="h2f-h2">3. 已連結的外掛</h2>
          <div v-if="!tokens.length" class="h2f-hint">尚未連結任何外掛</div>
          <div v-for="t in tokens" :key="t.id" class="h2f-row-main h2f-token">
            <Icon name="lucide:plug" class="h2f-row-chevron" />
            <div class="h2f-row-info">
              <div class="h2f-row-url">{{ t.label }}</div>
              <div class="h2f-row-sub">
                建立於 {{ formatTime(t.createdAt) }}・最後使用 {{ t.lastUsedAt ? formatTime(t.lastUsedAt) : '尚未使用' }}
              </div>
            </div>
            <UButton color="error" variant="outline" size="sm" icon="lucide:unplug" @click="revokeToken(t)">撤銷</UButton>
          </div>
        </section>
      </template>
    </UTabs>

    <UModal v-model:open="shotOpen" :title="shotTitle" class="h2f-modal">
      <template #body>
        <img v-if="shotSrc" :src="shotSrc" :alt="shotTitle" class="h2f-modal-img">
      </template>
    </UModal>
  </div>
</template>

<script setup lang="ts">
import { createReusableTemplate } from '@vueuse/core'
import { isEnabledFlag } from '~~/layers/tools/shared/figma-capture/enabled'
import { groupUploads, type UploadKind } from '~~/layers/tools/shared/figma-capture/uploadGroups'


const [DefineResult, ReuseResult] = createReusableTemplate<{ detail: any }>()

// 總開關關閉時不顯示擷取表單（伺服器端 POST 也會回 503）
const captureEnabled = isEnabledFlag(useRuntimeConfig().public.figmaCaptureEnabled)

type TabId = 'capture' | 'history' | 'plugin'
const activeTab = ref<TabId>('capture')
const tabItems = [
  { label: '擷取', icon: 'lucide:camera', slot: 'capture' as const, value: 'capture' },
  { label: '歷史紀錄', icon: 'lucide:history', slot: 'history' as const, value: 'history' },
  { label: 'Figma 外掛', icon: 'lucide:plug', slot: 'plugin' as const, value: 'plugin' },
]

const toast = useToast()

const viewportKeys = [
  { key: 'desktop' as const, label: '桌機版' },
  { key: 'mobile' as const, label: '手機版' },
]
const fontSourceLabel: Record<string, string> = {
  google: 'Google Fonts',
  typekit: 'Adobe Fonts',
  custom: '網站自訂',
  system: '系統字型',
}

const steps = ['queued', 'desktop', 'mobile', 'images', 'saving', 'done']
function stepLabel(step?: string) {
  switch (step) {
    case 'desktop': return '擷取桌機版'
    case 'mobile': return '擷取手機版'
    case 'images': return '下載圖片'
    case 'saving': return '儲存'
    case 'done': return '完成'
    default: return '排隊中'
  }
}
function statusInfo(status: string) {
  switch (status) {
    case 'done': return { label: '完成', cls: 'sc-badge-brand' }
    case 'failed': return { label: '失敗', cls: 'sc-badge-rose' }
    case 'running': return { label: '擷取中', cls: 'sc-badge-sky' }
    default: return { label: '排隊中', cls: 'sc-badge-sky' }
  }
}

function formatTime(v?: string | Date | null) {
  if (!v) return ''
  const d = new Date(v)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function copyText(text: string, okTitle: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.add({ title: okTitle, color: 'success' })
  } catch {
    toast.add({ title: '複製失敗，請手動選取', color: 'error' })
  }
}

function errMsg(e: any, fallback: string) {
  return e?.data?.statusMessage || e?.data?.message || fallback
}

/* ---------- 擷取 ---------- */
const targetUrl = ref('')
const submitting = ref(false)
const current = ref<any>(null)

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
const isActive = computed(() => current.value && (current.value.status === 'queued' || current.value.status === 'running'))
const stepIndex = computed(() => Math.max(steps.indexOf(current.value?.progress?.step || 'queued'), 0))
const progressText = computed(() => {
  const c = current.value
  if (!c) return ''
  if (c.progress?.step === 'queued' || c.status === 'queued') {
    return c.queuePosition ? `排隊中（第 ${c.queuePosition} 位）` : '排隊中'
  }
  return c.progress?.message || stepLabel(c.progress?.step)
})

let pollTimer: ReturnType<typeof setTimeout> | null = null
let pollErrors = 0
let unmounted = false

function stopPolling() {
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = null
}

async function pollOnce(id: string) {
  if (unmounted) return
  try {
    const res = await $fetch<{ data: any }>(`/api/tools/figma-capture/${id}`)
    if (unmounted) return
    pollErrors = 0
    current.value = res.data
    if (res.data.status === 'done' || res.data.status === 'failed') {
      stopPolling()
      if (res.data.status === 'failed') toast.add({ title: '擷取失敗', description: res.data.error, color: 'error' })
      refreshHistory()
      return
    }
  } catch (e: any) {
    if (unmounted) return
    pollErrors++
    if (pollErrors >= 3) {
      stopPolling()
      toast.add({ title: '無法取得擷取進度', description: errMsg(e, '請稍後到歷史紀錄查看'), color: 'error' })
      return
    }
  }
  pollTimer = setTimeout(() => pollOnce(id), 2000)
}

async function startCapture() {
  if (!isValidUrl.value || submitting.value || isActive.value) return
  submitting.value = true
  stopPolling()
  pollErrors = 0
  try {
    const res = await $fetch<{ data: { id: string, importCode: string } }>('/api/tools/figma-capture', {
      method: 'POST',
      body: { url: targetUrl.value.trim() },
    })
    current.value = {
      id: res.data.id,
      url: targetUrl.value.trim(),
      status: 'queued',
      progress: { step: 'queued' },
      importCode: res.data.importCode,
      queuePosition: null,
    }
    refreshHistory()
    pollOnce(res.data.id)
  } catch (e: any) {
    toast.add({ title: '無法開始擷取', description: errMsg(e, '請稍後再試'), color: 'error' })
  } finally {
    submitting.value = false
  }
}

/* ---------- 上傳 HTML ---------- */
const kindLabel: Record<UploadKind, string> = { desktop: '桌機', mobile: '手機', auto: '寬度自動判斷' }
const promptText = '每個有意義的區塊加上 `data-name="區塊名稱"`；重複出現的區塊（卡片、列表項目、按鈕）加上 `data-component="元件名稱"`；按鈕、連結、卡片的 hover 效果用 `:hover` CSS 規則寫，而且這些元素的基本樣式也要寫在 `<style>` 的 class 規則裡，不要寫在 style 屬性（style 屬性會蓋過 :hover），也不要只用 JavaScript。匯入 Figma 後會用這些名稱命名圖層與元件，並做出 Hover 狀態。'

// 與伺服器端上限一致
const MAX_FILES = 20
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_BYTES = 100 * 1024 * 1024

const files = ref<File[]>([])
const fileInput = ref<HTMLInputElement | null>(null)
const dragging = ref(false)
const uploading = ref(false)
const groups = computed(() => groupUploads(files.value.map(f => f.name)))

const uploadError = computed(() => {
  const list = files.value
  if (!list.length) return ''
  const bad = list.find(f => !/\.html?$/i.test(f.name))
  if (bad) return `「${bad.name}」不是 .html / .htm 檔`
  if (list.length > MAX_FILES) return `一次最多 ${MAX_FILES} 個檔案`
  const big = list.find(f => f.size > MAX_FILE_BYTES)
  if (big) return `「${big.name}」超過 20MB`
  if (list.reduce((n, f) => n + f.size, 0) > MAX_TOTAL_BYTES) return '檔案合計超過 100MB'
  return ''
})

function addFiles(list: FileList | File[] | null) {
  if (!list || uploading.value || batchActive.value) return
  let next = [...files.value]
  for (const f of Array.from(list)) {
    // 同名檔案：保留新的
    if (next.some(x => x.name === f.name)) {
      next = next.filter(x => x.name !== f.name)
      toast.add({ title: `已取代同名檔案 ${f.name}`, color: 'info' })
    }
    next.push(f)
  }
  files.value = next
}
function onPick(e: Event) {
  const el = e.target as HTMLInputElement
  addFiles(el.files)
  el.value = '' // 允許再次選同一個檔
}
function onDrop(e: DragEvent) {
  dragging.value = false
  addFiles(e.dataTransfer?.files ?? null)
}
// index = 原始順序；移除後 groupUploads 會用剩下的檔名重新分組
function removeFile(index: number) {
  files.value = files.value.filter((_, i) => i !== index)
}

interface BatchItem {
  id: string
  label: string
  importCode: string
  files: { fileName: string, viewport: string }[]
  detail: any
  open: boolean
  errors: number
  stalled: boolean // 輪詢連續失敗後停止；不再算進行中，避免鎖住上傳介面
}
const batch = ref<BatchItem[]>([])
const batchTimers = new Map<string, ReturnType<typeof setTimeout>>()
const batchActive = computed(() => batch.value.some(i => !i.stalled && (i.detail.status === 'queued' || i.detail.status === 'running')))

function stopBatchPolling() {
  batchTimers.forEach(t => clearTimeout(t))
  batchTimers.clear()
}

async function pollBatchItem(id: string) {
  if (unmounted) return
  const item = batch.value.find(i => i.id === id)
  if (!item) return
  try {
    const res = await $fetch<{ data: any }>(`/api/tools/figma-capture/${id}`)
    if (unmounted) return
    item.errors = 0
    item.detail = res.data
    if (res.data.status === 'done' || res.data.status === 'failed') {
      batchTimers.delete(id)
      if (res.data.status === 'done') item.open = true
      else toast.add({ title: `「${item.label}」擷取失敗`, description: res.data.error, color: 'error' })
      refreshHistory()
      return
    }
  } catch (e: any) {
    if (unmounted) return
    item.errors++
    if (item.errors >= 3) {
      batchTimers.delete(id)
      item.stalled = true
      item.open = true
      toast.add({ title: `無法取得「${item.label}」的進度`, description: errMsg(e, '請稍後到歷史紀錄查看'), color: 'error' })
      return
    }
  }
  batchTimers.set(id, setTimeout(() => pollBatchItem(id), 2000))
}

async function startUpload() {
  if (!files.value.length || uploadError.value || uploading.value || batchActive.value) return
  uploading.value = true
  stopBatchPolling()
  try {
    const fd = new FormData()
    for (const f of files.value) fd.append('files', f, f.name)
    const res = await $fetch<{ data: { batchId: string, captures: { id: string, label: string, importCode: string, files: { fileName: string, viewport: string }[] }[] } }>(
      '/api/tools/figma-capture/upload',
      { method: 'POST', body: fd },
    )
    batch.value = res.data.captures.map(c => ({
      ...c,
      detail: { id: c.id, status: 'queued', progress: { step: 'queued' }, importCode: c.importCode },
      open: false,
      errors: 0,
      stalled: false,
    }))
    files.value = []
    refreshHistory()
    batch.value.forEach(i => pollBatchItem(i.id))
  } catch (e: any) {
    toast.add({ title: '無法開始擷取', description: errMsg(e, '請稍後再試'), color: 'error' })
  } finally {
    uploading.value = false
  }
}

/* ---------- 截圖 modal ---------- */
const shotOpen = ref(false)
const shotSrc = ref('')
const shotTitle = ref('')
const shotUrl = (id: string, vp: string) => `/api/tools/figma-capture/${id}/screenshot/${vp}`
function openShot(id: string, vp: string, label: string) {
  shotSrc.value = shotUrl(id, vp)
  shotTitle.value = `${label}截圖`
  shotOpen.value = true
}

/* ---------- 歷史紀錄 ---------- */
const history = ref<any[]>([])
const historyLoading = ref(false)
const pagination = ref({ page: 1, hasNextPage: false })
const expandedId = ref<string | null>(null)

function normalizeRow(c: any) {
  return { ...c, id: String(c._id || c.id) }
}

async function loadHistory(page: number) {
  historyLoading.value = true
  try {
    const res = await $fetch<{ data: { captures: any[], pagination: any } }>('/api/tools/figma-capture', {
      query: { mine: 1, page, limit: 20 },
    })
    const rows = res.data.captures.map(normalizeRow)
    history.value = page === 1 ? rows : [...history.value, ...rows]
    pagination.value = res.data.pagination
  } catch (e: any) {
    toast.add({ title: '載入歷史紀錄失敗', description: errMsg(e, ''), color: 'error' })
  } finally {
    historyLoading.value = false
  }
}
const refreshHistory = () => loadHistory(1)
const loadMore = () => loadHistory(pagination.value.page + 1)

async function toggleRow(row: any) {
  if (expandedId.value === row.id) {
    expandedId.value = null
    return
  }
  expandedId.value = row.id
  // 列表 API 不含 fonts，展開時補抓完整資料
  if (row.fonts === undefined) {
    try {
      const res = await $fetch<{ data: any }>(`/api/tools/figma-capture/${row.id}`)
      const idx = history.value.findIndex(r => r.id === row.id)
      if (idx >= 0) history.value[idx] = { ...history.value[idx], ...res.data }
    } catch (e: any) {
      toast.add({ title: '載入詳細資料失敗', description: errMsg(e, ''), color: 'error' })
    }
  }
}

async function removeCapture(row: any) {
  if (!window.confirm('確定要刪除這筆擷取紀錄？')) return
  try {
    await $fetch(`/api/tools/figma-capture/${row.id}`, { method: 'DELETE' })
    history.value = history.value.filter(r => r.id !== row.id)
    if (current.value?.id === row.id) {
      stopPolling()
      current.value = null
    }
    toast.add({ title: '已刪除', color: 'success' })
  } catch (e: any) {
    toast.add({ title: '刪除失敗', description: errMsg(e, ''), color: 'error' })
  }
}

watch(activeTab, (v) => {
  if (v === 'history') refreshHistory()
  if (v === 'plugin') loadTokens()
})

/* ---------- Figma 外掛 ---------- */
const linking = ref(false)
const linkCode = ref('')
const linkExpiresAt = ref(0)
const now = ref(Date.now())
const linkRemaining = computed(() => Math.max(linkExpiresAt.value - now.value, 0))
const countdownText = computed(() => {
  const s = Math.ceil(linkRemaining.value / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
})
let tickTimer: ReturnType<typeof setInterval> | null = null

async function generateLinkCode() {
  linking.value = true
  try {
    const res = await $fetch<{ code: string, expiresAt: string }>('/api/tools/figma-plugin/link-code', { method: 'POST' })
    linkCode.value = res.code
    linkExpiresAt.value = new Date(res.expiresAt).getTime()
    now.value = Date.now()
  } catch (e: any) {
    toast.add({ title: '無法產生連結碼', description: errMsg(e, '請再試一次'), color: 'error' })
  } finally {
    linking.value = false
  }
}

const tokens = ref<any[]>([])
async function loadTokens() {
  try {
    const res = await $fetch<{ data: any[] }>('/api/tools/figma-plugin/tokens')
    tokens.value = res.data
  } catch (e: any) {
    toast.add({ title: '載入外掛列表失敗', description: errMsg(e, ''), color: 'error' })
  }
}
async function revokeToken(t: any) {
  if (!window.confirm(`確定要撤銷「${t.label}」？撤銷後該外掛需重新連結。`)) return
  try {
    await $fetch(`/api/tools/figma-plugin/tokens/${t.id}`, { method: 'DELETE' })
    tokens.value = tokens.value.filter(x => x.id !== t.id)
    toast.add({ title: '已撤銷', color: 'success' })
  } catch (e: any) {
    toast.add({ title: '撤銷失敗', description: errMsg(e, ''), color: 'error' })
  }
}

onMounted(() => {
  tickTimer = setInterval(() => { now.value = Date.now() }, 1000)
  loadTokens()
})
onBeforeUnmount(() => {
  unmounted = true
  stopPolling()
  stopBatchPolling()
  if (tickTimer) clearInterval(tickTimer)
})
</script>

<style scoped>
.h2f-card {
  background: var(--sc-surface);
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius-lg);
  padding: var(--sc-space-4);
}
.h2f-input-row,
.h2f-link-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sc-space-3);
}
.h2f-input { flex: 1; min-width: 14rem; }
.h2f-hint {
  margin-top: var(--sc-space-2);
  font-size: var(--sc-fs-sm);
  color: var(--sc-text-3);
}
.h2f-countdown { margin-top: 0; }
.h2f-error-text {
  margin-top: var(--sc-space-2);
  font-size: var(--sc-fs-sm);
  color: var(--sc-rose);
}
.h2f-h2 {
  font-size: var(--sc-fs-lg);
  font-weight: 600;
  color: var(--sc-text);
  margin-bottom: var(--sc-space-3);
}
.h2f-steps {
  margin: var(--sc-space-3) 0 0 1.25rem;
  font-size: var(--sc-fs-md);
  color: var(--sc-text-2);
  list-style: decimal;
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-1);
}
.h2f-steps code,
.h2f-code,
.h2f-row-code {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
}
.h2f-progress-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sc-space-3);
  margin-bottom: var(--sc-space-3);
}
.h2f-progress-url {
  font-size: var(--sc-fs-md);
  color: var(--sc-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.h2f-progress-text {
  font-size: var(--sc-fs-sm);
  color: var(--sc-text-2);
  margin-bottom: var(--sc-space-2);
}
.h2f-disabled {
  display: flex;
  align-items: flex-start;
  gap: var(--sc-space-3);
}
.h2f-disabled .h2f-h2 { margin-bottom: 0; }
.h2f-disabled-icon {
  width: 1.25rem;
  height: 1.25rem;
  color: var(--sc-text-3);
  flex-shrink: 0;
  margin-top: 0.125rem;
}
.h2f-fail {
  display: flex;
  align-items: center;
  gap: var(--sc-space-2);
  color: var(--sc-rose);
  font-size: var(--sc-fs-md);
}
.h2f-label {
  font-size: var(--sc-fs-sm);
  font-weight: 500;
  color: var(--sc-text-2);
}
.h2f-result { display: flex; flex-direction: column; gap: var(--sc-space-5); }
.h2f-code-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: var(--sc-space-3);
  flex-wrap: wrap;
}
.h2f-code {
  font-size: var(--sc-fs-5xl);
  font-weight: 700;
  letter-spacing: 0.12em;
  color: var(--sc-text);
}
.h2f-shots {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--sc-space-4);
}
.h2f-shot {
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-2);
  padding: var(--sc-space-3);
  background: var(--sc-surface-2);
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius-lg);
  cursor: pointer;
  text-align: left;
  color: var(--sc-text-2);
}
.h2f-shot:disabled { cursor: default; }
.h2f-shot:not(:disabled):hover { border-color: var(--sc-border-2); }
.h2f-shot-img {
  width: 100%;
  height: 14rem;
  object-fit: cover;
  object-position: top;
  border-radius: var(--sc-radius);
  background: var(--sc-surface-3);
}
.h2f-shot-empty {
  height: 14rem;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--sc-fs-sm);
  color: var(--sc-text-3);
}
.h2f-shot-meta {
  display: flex;
  justify-content: space-between;
  font-size: var(--sc-fs-sm);
}
.h2f-stats {
  display: flex;
  gap: var(--sc-space-6);
  font-size: var(--sc-fs-md);
  color: var(--sc-text-2);
}
.h2f-warn { color: var(--sc-rose); }
.h2f-font-list {
  margin-top: var(--sc-space-2);
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: var(--sc-space-3);
}
.h2f-font {
  display: flex;
  align-items: center;
  gap: var(--sc-space-2);
  font-size: var(--sc-fs-md);
  color: var(--sc-text);
}

.h2f-history { padding: 0; }
.h2f-history > .h2f-hint { padding: var(--sc-space-4); margin: 0; }
.h2f-row { border-bottom: 1px solid var(--sc-border); }
.h2f-row:last-of-type { border-bottom: 0; }
.h2f-row-main {
  display: flex;
  align-items: center;
  gap: var(--sc-space-4);
  padding: var(--sc-space-4);
  cursor: pointer;
}
.h2f-row-main:hover { background: var(--sc-surface-2); }
.h2f-token { cursor: default; padding-left: 0; padding-right: 0; }
.h2f-token:hover { background: none; }
.h2f-row-chevron { color: var(--sc-text-3); flex-shrink: 0; }
.h2f-row-info { flex: 1; min-width: 0; }
.h2f-row-url {
  font-size: var(--sc-fs-md);
  color: var(--sc-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.h2f-row-sub { font-size: var(--sc-fs-xs); color: var(--sc-text-3); }
.h2f-row-code { font-size: var(--sc-fs-base); color: var(--sc-text-2); }
.h2f-row-detail { padding: var(--sc-space-4); background: var(--sc-surface-2); }
.h2f-more { display: flex; justify-content: center; padding: var(--sc-space-4); }

.h2f-entry {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--sc-space-6);
  max-width: 52rem;
}
.h2f-entry ~ .h2f-card { max-width: 52rem; }
.h2f-square {
  aspect-ratio: 1 / 1;
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-4);
  min-height: 0;
}
.h2f-square-head { display: flex; align-items: center; gap: var(--sc-space-2); }
.h2f-square-icon { width: 1.125rem; height: 1.125rem; color: var(--color-brand-600); }
.h2f-square-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.h2f-square-body .h2f-groups { flex: 1; min-height: 0; overflow-y: auto; }
.h2f-square-body .h2f-group { flex-shrink: 0; }
.h2f-square-center { justify-content: center; }
.h2f-square-input { width: 100%; }
.h2f-square-foot { display: flex; justify-content: flex-end; }
.h2f-drop {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--sc-space-2);
  padding: var(--sc-space-6);
  border: 1px dashed var(--sc-border-2);
  border-radius: var(--sc-radius-lg);
  background: var(--sc-surface-2);
  text-align: center;
}
.h2f-drop-fill { flex: 1; justify-content: center; }
.h2f-drop-compact { flex-direction: row; justify-content: center; flex-shrink: 0; padding: var(--sc-space-3); }
.h2f-drop-active { border-color: var(--color-brand-500); background: var(--color-brand-50); }
.h2f-drop-icon { width: 1.5rem; height: 1.5rem; color: var(--sc-text-3); }
.h2f-drop-text { font-size: var(--sc-fs-md); color: var(--sc-text-2); }
.h2f-file-input { display: none; }
.h2f-groups { display: flex; flex-direction: column; gap: var(--sc-space-3); margin-top: var(--sc-space-4); }
.h2f-group {
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius);
  padding: var(--sc-space-3);
}
.h2f-group-name { font-size: var(--sc-fs-md); font-weight: 600; color: var(--sc-text); margin-bottom: var(--sc-space-2); }
.h2f-file { display: flex; align-items: center; gap: var(--sc-space-3); }
.h2f-file-name {
  flex: 1;
  min-width: 0;
  font-size: var(--sc-fs-base);
  color: var(--sc-text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.h2f-upload-badge { margin-left: var(--sc-space-2); }
.h2f-prompt { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--sc-space-4); }
.h2f-prompt-text { font-size: var(--sc-fs-md); color: var(--sc-text-2); margin-top: var(--sc-space-1); }

.h2f-modal-img { width: 100%; height: auto; }

.h2f-tabs :deep([data-slot="content"]) {
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-6);
}

@media (max-width: 40rem) {
  .h2f-entry { grid-template-columns: minmax(0, 1fr); }
  .h2f-square { aspect-ratio: auto; }
}

@media (max-width: 1100px) {
  .h2f-shots { grid-template-columns: minmax(0, 1fr); }
  .h2f-row-code { display: none; }
}
</style>

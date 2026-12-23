<!-- AI 服務 › 站台詳細 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <NuxtLink to="/ai/sites" class="sc-page-head-icon-btn" title="站台列表" aria-label="站台列表"><UIcon name="i-lucide-arrow-left" /></NuxtLink>
        <h1 class="sc-page-title">{{ site?.name || id }}</h1>
        <span v-if="site" class="sc-code">{{ site.site_id }}</span>
        <span v-if="site" class="sc-badge" :class="site.status === 'active' ? 'sc-badge-brand' : 'sc-badge-neutral'">{{ site.status === 'active' ? '啟用' : '暫停' }}</span>
      </div>
    </div>

    <div v-if="site" class="site-grid">
      <section class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">基本資料</h2></div>
        <form class="sc-card-body grid gap-4 sm:grid-cols-2" @submit.prevent="save">
          <UFormField label="站台代號"><UInput :model-value="site.site_id" disabled class="w-full" /></UFormField>
          <UFormField label="名稱"><UInput v-model="form.name" class="w-full" /></UFormField>
          <UFormField label="客戶ID"><UInput v-model="form.customer_id" class="w-full" /></UFormField>
          <UFormField label="每月額度（美金）" hint="每月 1 號（台北）重新計算" :error="quotaError || undefined"><UInput v-model.number="form.quota_usd" type="number" min="0" step="0.01" class="w-full" /></UFormField>
          <UFormField label="合約起日（台北）"><UInput v-model="form.start" type="date" class="w-full" /></UFormField>
          <UFormField label="合約最後一天（台北，含）"><UInput v-model="form.end" type="date" class="w-full" /></UFormField>
          <div class="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
            <p class="sc-soft">
              <template v-if="site.month_start">本月已用 <span class="sc-money">{{ formatUsd(site.used_usd) }}</span>（{{ pctText }}，{{ monthText }}）</template>
              <template v-else>目前不在合約期間內，AI 呼叫會被拒絕</template>；合約期間設定後無法清除，只能改日期。
            </p>
            <UButton type="submit" label="儲存" :loading="saving" :disabled="saving || !dirty || !!quotaError" />
          </div>
        </form>
      </section>

      <div class="site-side">
        <section class="sc-card">
          <div class="sc-card-head"><h2 class="sc-card-title">狀態</h2></div>
          <div class="sc-card-body">
            <UButton
              :color="site.status === 'active' ? 'warning' : 'success'"
              variant="outline"
              :icon="site.status === 'active' ? 'i-lucide-pause' : 'i-lucide-play'"
              :label="site.status === 'active' ? '暫停站台' : '恢復站台'"
              @click="toggleStatus"
            />
          </div>
        </section>

        <section class="sc-card">
          <div class="sc-card-head"><h2 class="sc-card-title">Anthropic 金鑰</h2></div>
          <div class="sc-card-body space-y-3">
            <p class="sc-soft">目前：<span v-if="site.anthropic_key_last4" class="sc-code">****{{ site.anthropic_key_last4 }}</span><span v-else>未設</span></p>
            <form v-if="keyOpen" class="flex flex-wrap gap-2" autocomplete="off" @submit.prevent="submitKey">
              <UInput v-model="keyInput" type="password" autocomplete="new-password" placeholder="貼上新的金鑰" class="min-w-0 flex-1" />
              <UButton type="submit" label="送出" :loading="keySaving" :disabled="!keyInput.trim() || keySaving" />
              <UButton variant="ghost" color="neutral" label="取消" @click="closeKey" />
            </form>
            <UButton v-else variant="outline" color="neutral" icon="i-lucide-key-round" label="設定金鑰" @click="() => { keyOpen = true }" />
          </div>
        </section>

        <section class="sc-card">
          <div class="sc-card-head"><h2 class="sc-card-title">授權碼</h2></div>
          <div class="sc-card-body space-y-3">
            <p class="sc-soft">目前：<span class="sc-badge" :class="site.has_token ? 'sc-badge-brand' : 'sc-badge-neutral'">{{ site.has_token ? '已設' : '未設' }}</span>　授權碼只會在換發時顯示一次。</p>
            <UButton variant="outline" color="warning" icon="i-lucide-refresh-cw" label="換發授權碼" @click="rotate" />
          </div>
        </section>
      </div>

      <section class="sc-card site-usage">
        <div class="sc-card-head flex-wrap">
          <h2 class="sc-card-title">每月用量</h2>
          <div class="flex flex-wrap items-end gap-2">
            <UFormField label="起"><UInput v-model="uFrom" type="month" /></UFormField>
            <UFormField label="迄"><UInput v-model="uTo" type="month" /></UFormField>
            <UButton variant="outline" color="neutral" label="查詢" @click="loadUsage" />
          </div>
        </div>
        <div class="overflow-x-auto">
          <table class="sc-table">
            <thead>
              <tr>
                <th>月份</th><th class="sc-th-right">呼叫次數</th><th class="sc-th-right">成本 USD</th><th>依功能</th>
                <th class="sc-th-right">輸入 token</th><th class="sc-th-right">輸出 token</th><th class="sc-th-right">快取讀 token</th><th class="sc-th-right">快取寫 token</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="m in months" :key="m.month">
                <td class="sc-nowrap">{{ m.month }}</td><td class="sc-td-right sc-num">{{ m.calls }}</td><td class="sc-td-right sc-money">{{ formatUsd(m.cost_usd) }}</td>
                <td>
                  <span v-for="g in sumByGroup(m.kinds)" :key="g.group" class="kind-chip" :title="kindTitle(m, g.group)">{{ g.group }} <span class="sc-money">{{ formatUsd(g.cost_usd) }}</span></span>
                </td>
                <td class="sc-td-right sc-num">{{ m.input_tokens }}</td><td class="sc-td-right sc-num">{{ m.output_tokens }}</td><td class="sc-td-right sc-num">{{ m.cache_read_tokens }}</td><td class="sc-td-right sc-num">{{ m.cache_write_tokens }}</td>
              </tr>
              <tr v-if="!months.length"><td colspan="8" class="py-6 text-center sc-soft">沒有用量</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
    <p v-else-if="!loading" class="sc-soft">找不到這個站台。</p>

    <AiTokenRevealDialog v-model="newToken" />
  </div>
</template>

<script setup lang="ts">
import type { AiSite, AiSitePatch, AiUsageMonth } from '../../../../shared/types'
import { formatUsd, periodFromApi, periodToApi, usagePercent } from '../../../utils/aiDates'
import { kindGroup, kindLabel, sumByGroup } from '../../../utils/aiKinds'

const route = useRoute()
const id = computed(() => String(route.params.id))
const svc = useAiSites()
const toast = useToast()
const { confirm } = useConfirm()

const site = ref<AiSite | null>(null)
const loading = ref(true)
const saving = ref(false)
const form = reactive({ name: '', customer_id: '', quota_usd: 0 as number | string, start: '', end: '' })

const pctText = computed(() => {
  const p = site.value ? usagePercent(site.value.used_usd, site.value.quota_usd) : null
  return p === null ? '未設額度' : `${Math.floor(p)}%`
})

// 本計費月的範圍（台北日期，最後一天含）
const monthText = computed(() => {
  const p = site.value ? periodFromApi(site.value.month_start, site.value.month_end) : null
  return p?.start ? `${p.start}～${p.end}` : ''
})

// 滑過群組時列出各步驟的次數與費用
function kindTitle(m: AiUsageMonth, group: string): string {
  return (m.kinds ?? []).filter(k => kindGroup(k.kind) === group)
    .map(k => `${kindLabel(k.kind)}：${k.calls} 次，${formatUsd(k.cost_usd)}`).join('\n')
}

// 清空欄位時 v-model.number 會給空字串；空白、非數字、負數都不能存
const quotaError = computed(() => {
  const raw = form.quota_usd
  if (raw === '' || raw === null || raw === undefined || String(raw).trim() === '') return '請輸入額度'
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? '' : '額度必須是 0 以上的數字'
})

function fillForm(s: AiSite) {
  const p = periodFromApi(s.period_start, s.period_end)
  Object.assign(form, { name: s.name, customer_id: s.customer_id, quota_usd: s.quota_usd, start: p.start, end: p.end })
}

// 只送使用者改過的欄位；期間兩個一起送（沒設過就不送 null）
function buildPatch(): AiSitePatch {
  const s = site.value!
  const patch: AiSitePatch = {}
  if (form.name !== s.name) patch.name = form.name
  if (form.customer_id !== s.customer_id) patch.customer_id = form.customer_id
  if (Number(form.quota_usd) !== s.quota_usd) patch.quota_usd = Number(form.quota_usd)
  const p = periodFromApi(s.period_start, s.period_end)
  if (form.start !== p.start || form.end !== p.end) Object.assign(patch, periodToApi(form.start, form.end))
  return patch
}

const dirty = computed(() => {
  if (!site.value) return false
  const s = site.value
  const p = periodFromApi(s.period_start, s.period_end)
  return form.name !== s.name || form.customer_id !== s.customer_id || Number(form.quota_usd) !== s.quota_usd || form.start !== p.start || form.end !== p.end
})

async function load() {
  loading.value = true
  try {
    site.value = await svc.get(id.value)
    fillForm(site.value)
    await loadUsage()
  }
  catch { site.value = null }
  finally { loading.value = false }
}

async function save() {
  if (!site.value || quotaError.value) return
  let patch: AiSitePatch
  try {
    patch = buildPatch()
  }
  catch {
    toast.add({ title: '期間需要同時填起日與最後一天', color: 'warning' })
    return
  }
  if (!Object.keys(patch).length) return
  if (patch.quota_usd === 0) {
    const ok = await confirm({ title: '額度設為 0？', message: '額度 0 會讓站台無法呼叫 AI，確定要儲存嗎？', confirmText: '儲存', color: 'warning' })
    if (!ok) return
  }
  saving.value = true
  try {
    site.value = await svc.update(id.value, patch)
    fillForm(site.value)
    toast.add({ title: '已儲存', color: 'success' })
  }
  catch { /* 已提示 */ }
  finally { saving.value = false }
}

async function toggleStatus() {
  if (!site.value) return
  const suspend = site.value.status === 'active'
  const ok = await confirm({
    title: suspend ? '暫停站台？' : '恢復站台？',
    message: suspend ? '暫停後，這個站台的 AI 呼叫會被拒絕。' : '恢復後，這個站台可以再呼叫 AI。',
    confirmText: suspend ? '暫停' : '恢復',
    color: suspend ? 'warning' : 'primary',
  })
  if (!ok) return
  try {
    const r = await svc.update(id.value, { status: suspend ? 'suspended' : 'active' })
    // 只更新狀態，保留基本資料表單裡還沒儲存的修改
    site.value = { ...site.value, status: r.status }
  }
  catch { /* 已提示 */ }
}

// Anthropic 金鑰：送出後立刻清空，不回顯
const keyOpen = ref(false)
const keyInput = ref('')
const keySaving = ref(false)
function closeKey() {
  keyInput.value = ''
  keyOpen.value = false
}
async function submitKey() {
  const key = keyInput.value.trim()
  if (!key) return
  keyInput.value = ''
  keySaving.value = true
  try {
    const r = await svc.setKey(id.value, key)
    if (site.value) site.value = { ...site.value, anthropic_key_last4: r.anthropic_key_last4 }
    keyOpen.value = false
    toast.add({ title: '金鑰已更新', color: 'success' })
  }
  catch { /* 已提示 */ }
  finally { keySaving.value = false }
}

// 授權碼：只留在 newToken，對話框關閉就清成 null
const newToken = ref<string | null>(null)
async function rotate() {
  const ok = await confirm({
    title: '換發授權碼？',
    message: '舊授權碼立即失效，客戶站要重新填',
    confirmText: '換發',
    color: 'warning',
  })
  if (!ok) return
  try {
    const r = await svc.rotateToken(id.value)
    newToken.value = r.token
    if (site.value) site.value = { ...site.value, has_token: true }
  }
  catch { /* 已提示 */ }
}

// 每月用量（預設近 12 個月，含本月）
const nowMonth = new Date(Date.now() + 8 * 3600_000)
const uTo = ref(nowMonth.toISOString().slice(0, 7))
const uFrom = ref(new Date(Date.UTC(nowMonth.getUTCFullYear() - 1, nowMonth.getUTCMonth() + 1, 1)).toISOString().slice(0, 7))
const months = ref<AiUsageMonth[]>([])

async function loadUsage() {
  if (!/^\d{4}-\d{2}$/.test(uFrom.value) || !/^\d{4}-\d{2}$/.test(uTo.value) || uFrom.value > uTo.value) return
  try {
    // 伺服器的 from/to 是 YYYY-MM（含）
    const r = await svc.usage(id.value, uFrom.value, uTo.value)
    months.value = r.months
  }
  catch { months.value = [] }
}

// 有未儲存的修改時，離開頁面要先確認
onBeforeRouteLeave(async () => {
  if (!dirty.value) return true
  return await confirm({ title: '離開這一頁？', message: '基本資料有尚未儲存的修改，離開後會遺失。', confirmText: '離開', color: 'warning' })
})
function onBeforeUnload(e: BeforeUnloadEvent) {
  if (dirty.value) e.preventDefault()
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))

onMounted(load)
useHead({ title: computed(() => `${id.value} - AI 站台 - ES Console`) })
</script>

<style scoped>
.site-grid { display: grid; gap: var(--sc-space-7); grid-template-columns: minmax(0, 1fr); }
.site-side { display: flex; flex-direction: column; gap: var(--sc-space-7); }
@media (min-width: 1100px) {
  .site-grid { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); align-items: start; }
  .site-usage { grid-column: 1 / -1; }
}
.kind-chip { display: inline-block; margin-right: var(--sc-space-3); white-space: nowrap; }
</style>

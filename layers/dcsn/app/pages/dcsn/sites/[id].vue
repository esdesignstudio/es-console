<!-- 臘腸狗 MCP › 站台詳細 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <NuxtLink to="/dcsn/sites" class="sc-page-head-icon-btn" title="站台列表" aria-label="站台列表"><UIcon name="i-lucide-arrow-left" /></NuxtLink>
        <h1 class="sc-page-title">{{ site?.name || id }}</h1>
        <span v-if="site" class="sc-code">{{ site.key }}</span>
        <span v-if="site" class="sc-badge" :class="site.env === 'prod' ? 'sc-badge-rose' : 'sc-badge-sky'">{{ site.env === 'prod' ? '正式' : '測試' }}</span>
        <span v-if="site && site.env === 'test'" class="sc-badge sc-badge-brand">常開</span>
        <span v-else-if="site" class="sc-badge" :class="site.open ? 'sc-badge-brand' : 'sc-badge-neutral'">{{ site.open ? `可寫入到 ${untilText(site.enabledUntil)}` : '只能讀取' }}</span>
      </div>
    </div>

    <div v-if="site" class="site-grid">
      <section class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">基本資料</h2></div>
        <form class="sc-card-body grid gap-4 sm:grid-cols-2" autocomplete="off" @submit.prevent="save">
          <DcsnAccountNote />
          <UFormField label="站台代號（key）"><UInput :model-value="site.key" disabled class="w-full" /></UFormField>
          <UFormField label="名稱"><UInput v-model="form.name" class="w-full" /></UFormField>
          <UFormField label="環境">
            <USelect v-model="form.env" :items="[{ label: '測試', value: 'test' }, { label: '正式', value: 'prod' }]" value-key="value" class="w-full" />
          </UFormField>
          <UFormField label="後端網址" hint="只取網域"><UInput v-model="form.backendUrl" autocomplete="off" class="w-full" /></UFormField>
          <UFormField label="專用帳號"><UInput v-model="form.username" autocomplete="off" class="w-full" /></UFormField>
          <UFormField label="密碼" hint="不改就留空"><UInput v-model="form.password" type="password" autocomplete="new-password" placeholder="••••••••" class="w-full" /></UFormField>
          <div class="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
            <p class="sc-soft">改網址、帳號或密碼時，會用新的帳密重新登入驗證。</p>
            <UButton type="submit" label="儲存" :loading="saving" :disabled="saving || !dirty" />
          </div>
        </form>
      </section>

      <section class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">開關</h2></div>
        <div class="sc-card-body space-y-3">
          <p v-if="site.env === 'test'" class="sc-soft">
            測試站常開：AI 隨時可以讀取、寫入。改成正式站後，要打開才能寫入。
          </p>
          <p v-else class="sc-soft">
            {{ site.open ? `目前可以寫入，到 ${untilText(site.enabledUntil)} 自動關閉。` : '目前關閉：AI 只能讀取，不能寫入或發布。' }}
          </p>
          <div v-if="site.env !== 'test'" class="flex flex-wrap items-center gap-2">
            <USelect v-model="hours" :items="[...HOUR_OPTIONS]" value-key="value" class="w-28" />
            <UButton :label="site.open ? '延長' : '打開'" :loading="toggling" :disabled="toggling" @click="open" />
            <UButton v-if="site.open" variant="outline" color="neutral" label="關閉" :disabled="toggling" @click="close" />
          </div>
        </div>
      </section>
    </div>
    <p v-else-if="!loading" class="sc-soft">找不到這個站台。</p>
  </div>
</template>

<script setup lang="ts">
import type { SitePatchInput, SiteView } from '../../../../shared/types'
import { DEFAULT_HOURS, HOUR_OPTIONS, hoursLabel, untilText, type OpenHours } from '../../../utils/dcsnTime'

const route = useRoute()
const id = computed(() => String(route.params.id))
const svc = useDcsn()
const toast = useToast()
const { confirm } = useConfirm()

const site = ref<SiteView | null>(null)
const loading = ref(true)
const saving = ref(false)
const toggling = ref(false)
const hours = ref<OpenHours>(DEFAULT_HOURS)
const form = reactive({ name: '', env: 'test' as 'test' | 'prod', backendUrl: '', username: '', password: '' })

function fillForm(s: SiteView) {
  Object.assign(form, { name: s.name, env: s.env, backendUrl: s.backendUrl, username: s.username, password: '' })
}

function buildPatch(): SitePatchInput {
  const s = site.value!
  const patch: SitePatchInput = {}
  if (form.name.trim() !== s.name) patch.name = form.name.trim()
  if (form.env !== s.env) patch.env = form.env
  if (form.backendUrl.trim() !== s.backendUrl) patch.backendUrl = form.backendUrl.trim()
  if (form.username.trim() !== s.username) patch.username = form.username.trim()
  if (form.password) patch.password = form.password
  return patch
}

const dirty = computed(() => !!site.value && Object.keys(buildPatch()).length > 0)

async function load() {
  loading.value = true
  try {
    site.value = await svc.getSite(id.value)
    fillForm(site.value)
  }
  catch { site.value = null }
  finally { loading.value = false }
}

async function save() {
  if (!site.value || !dirty.value) return
  saving.value = true
  try {
    site.value = await svc.updateSite(id.value, buildPatch())
    fillForm(site.value)
    toast.add({ title: '已儲存', color: 'success' })
  }
  catch { /* 已提示 */ }
  finally {
    form.password = ''
    saving.value = false
  }
}

async function open() {
  if (!site.value) return
  if (site.value.env === 'prod') {
    const ok = await confirm({ title: '打開正式站？', message: `打開後 ${hoursLabel(hours.value)}內，AI 可以寫入、發布這個正式站的內容。`, confirmText: '打開', color: 'warning' })
    if (!ok) return
  }
  toggling.value = true
  try {
    site.value = await svc.openSite(id.value, hours.value)
    toast.add({ title: '已打開', color: 'success' })
  }
  catch { /* 已提示 */ }
  finally { toggling.value = false }
}

async function close() {
  toggling.value = true
  try {
    site.value = await svc.closeSite(id.value)
    toast.add({ title: '已關閉', color: 'success' })
  }
  catch { /* 已提示 */ }
  finally { toggling.value = false }
}

onBeforeRouteLeave(async () => {
  if (!dirty.value) return true
  return await confirm({ title: '離開這一頁？', message: '有尚未儲存的修改，離開後會遺失。', confirmText: '離開', color: 'warning' })
})

onMounted(load)
useHead({ title: computed(() => `${site.value?.name || id.value} - 臘腸狗站台 - ES Console`) })
</script>

<style scoped>
.site-grid { display: grid; gap: var(--sc-space-7); grid-template-columns: minmax(0, 1fr); }
@media (min-width: 1100px) {
  .site-grid { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); align-items: start; }
}
</style>

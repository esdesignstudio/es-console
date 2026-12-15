<!-- 臘腸狗 MCP › 站台列表 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">臘腸狗站台</h1>
        <span class="sc-soft">{{ loading ? '' : `共 ${sites.length} 個` }}</span>
      </div>
      <div class="sc-page-head-actions">
        <UButton icon="i-lucide-plus" label="新增站台" @click="openCreate" />
      </div>
    </div>

    <div class="sc-table-wrap">
      <table class="sc-table">
        <thead>
          <tr>
            <th>名稱</th>
            <th>key</th>
            <th>環境</th>
            <th>狀態</th>
            <th>開關</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in sites" :key="s.id" class="cursor-pointer" @click="navigateTo(`/dcsn/sites/${encodeURIComponent(s.id)}`)">
            <td class="sc-nowrap"><span class="sc-name-main">{{ s.name }}</span></td>
            <td><span class="sc-code">{{ s.key }}</span></td>
            <td><span class="sc-badge" :class="s.env === 'prod' ? 'sc-badge-rose' : 'sc-badge-sky'">{{ s.env === 'prod' ? '正式' : '測試' }}</span></td>
            <td>
              <span v-if="s.env === 'test'" class="sc-badge sc-badge-brand">常開</span>
              <span v-else class="sc-badge" :class="s.open ? 'sc-badge-brand' : 'sc-badge-neutral'">{{ s.open ? `可寫入到 ${untilText(s.enabledUntil)}` : '只能讀取' }}</span>
            </td>
            <td @click.stop>
              <span v-if="s.env === 'test'" class="sc-soft text-sm">測試站不用打開</span>
              <div v-else class="flex items-center gap-2">
                <USelect v-model="hours[s.id]" :items="[...HOUR_OPTIONS]" value-key="value" class="w-28" />
                <UButton size="sm" :label="s.open ? '延長' : '打開'" :loading="busy === s.id" :disabled="busy === s.id" @click="open(s)" />
                <UButton v-if="s.open" size="sm" variant="outline" color="neutral" label="關閉" :disabled="busy === s.id" @click="close(s)" />
              </div>
            </td>
          </tr>
          <tr v-if="!loading && !sites.length">
            <td colspan="5" class="py-8 text-center sc-soft">尚無站台</td>
          </tr>
        </tbody>
      </table>
    </div>

    <UModal v-model:open="createOpen" title="新增站台">
      <template #body>
        <form id="dcsnSiteCreate" class="grid gap-3 sm:grid-cols-2" autocomplete="off" @submit.prevent="submitCreate">
          <DcsnAccountNote />
          <p class="sc-muted sm:col-span-2">第一次新增？<NuxtLink to="/dcsn/guide#add-site" class="underline underline-offset-2">看逐步說明</NuxtLink>（專用帳號怎麼建、各欄位填什麼、失敗訊息怎麼處理）。</p>
          <UFormField label="站台代號（key）" hint="小寫英數與 -，2–40 字，AI 用它指定站台" :error="form.key && !keyValid ? '格式不正確' : undefined">
            <UInput v-model="form.key" autocomplete="off" class="w-full" />
          </UFormField>
          <UFormField label="名稱"><UInput v-model="form.name" class="w-full" /></UFormField>
          <UFormField label="環境">
            <USelect v-model="form.env" :items="[{ label: '測試', value: 'test' }, { label: '正式', value: 'prod' }]" value-key="value" class="w-full" />
          </UFormField>
          <UFormField label="後端網址" hint="只取網域，例如 https://cms.example.com"><UInput v-model="form.backendUrl" autocomplete="off" class="w-full" /></UFormField>
          <UFormField label="專用帳號"><UInput v-model="form.username" autocomplete="off" class="w-full" /></UFormField>
          <UFormField label="密碼"><UInput v-model="form.password" type="password" autocomplete="new-password" class="w-full" /></UFormField>
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton variant="ghost" color="neutral" label="取消" @click="() => { createOpen = false }" />
          <UButton type="submit" form="dcsnSiteCreate" label="新增" :loading="creating" :disabled="!canCreate || creating" />
        </div>
      </template>
    </UModal>
  </div>
</template>

<script setup lang="ts">
import type { SiteView } from '../../../../shared/types'
import { DEFAULT_HOURS, HOUR_OPTIONS, hoursLabel, untilText, type OpenHours } from '../../../utils/dcsnTime'

const svc = useDcsn()
const toast = useToast()
const { confirm } = useConfirm()
const sites = ref<SiteView[]>([])
const loading = ref(true)
const busy = ref('')
const hours = reactive<Record<string, OpenHours>>({})
const createOpen = ref(false)
const creating = ref(false)
const form = reactive({ key: '', name: '', env: 'test' as 'test' | 'prod', backendUrl: '', username: '', password: '' })
const keyValid = computed(() => /^[a-z0-9-]{2,40}$/.test(form.key))
const canCreate = computed(() => keyValid.value && !!form.name.trim() && !!form.backendUrl.trim() && !!form.username.trim() && !!form.password)

async function load() {
  loading.value = true
  try {
    sites.value = await svc.listSites()
    for (const s of sites.value) hours[s.id] ??= DEFAULT_HOURS
  }
  catch { /* useApi 已顯示錯誤 */ }
  finally { loading.value = false }
}

function replace(s: SiteView) {
  const i = sites.value.findIndex(x => x.id === s.id)
  if (i >= 0) sites.value[i] = s
}

async function open(s: SiteView) {
  const h = hours[s.id] ?? DEFAULT_HOURS
  if (s.env === 'prod') {
    const ok = await confirm({ title: '打開正式站？', message: `打開後 ${hoursLabel(h)}內，AI 可以寫入、發布「${s.name}」的內容。`, confirmText: '打開', color: 'warning' })
    if (!ok) return
  }
  busy.value = s.id
  try {
    replace(await svc.openSite(s.id, h))
    toast.add({ title: '已打開', color: 'success' })
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}

async function close(s: SiteView) {
  busy.value = s.id
  try {
    replace(await svc.closeSite(s.id))
    toast.add({ title: '已關閉', color: 'success' })
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}

function openCreate() {
  Object.assign(form, { key: '', name: '', env: 'test', backendUrl: '', username: '', password: '' })
  createOpen.value = true
}

async function submitCreate() {
  if (!canCreate.value) return
  creating.value = true
  try {
    const s = await svc.createSite({ ...form, name: form.name.trim(), backendUrl: form.backendUrl.trim(), username: form.username.trim() })
    form.password = ''
    createOpen.value = false
    await navigateTo(`/dcsn/sites/${encodeURIComponent(s.id)}`)
  }
  catch { /* 已提示 */ }
  finally { creating.value = false }
}

onMounted(load)
useHead({ title: '臘腸狗站台 - ES Console' })
</script>

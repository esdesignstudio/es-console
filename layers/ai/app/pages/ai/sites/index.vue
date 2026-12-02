<!-- AI 服務 › 站台列表 -->
<template>
  <div class="mx-auto max-w-6xl space-y-4">
    <div class="flex items-center justify-between">
      <h1 class="text-xl font-bold text-(--ui-text-highlighted)">AI 服務 › 站台</h1>
      <div class="flex gap-2">
        <UButton icon="i-lucide-plus" label="新增站台" @click="openCreate" />
        <UButton icon="i-lucide-download" variant="outline" color="neutral" label="匯出用量 CSV" @click="() => { exportOpen = true }" />
      </div>
    </div>

    <div class="overflow-x-auto rounded-lg border border-(--es-border) bg-(--ui-bg)">
      <table class="w-full text-sm">
        <thead class="bg-(--ui-bg-muted) text-left text-(--ui-text-muted)">
          <tr>
            <th class="px-3 py-2 font-medium">站台ID</th>
            <th class="px-3 py-2 font-medium">名稱</th>
            <th class="px-3 py-2 font-medium">客戶ID</th>
            <th class="px-3 py-2 font-medium">狀態</th>
            <th class="px-3 py-2 font-medium">本期已用／額度</th>
            <th class="px-3 py-2 font-medium">期間</th>
            <th class="px-3 py-2 font-medium">金鑰</th>
            <th class="px-3 py-2 font-medium">授權碼</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="s in sites"
            :key="s.site_id"
            class="cursor-pointer border-t border-(--es-border) hover:bg-(--ui-bg-muted)"
            @click="navigateTo(`/ai/sites/${encodeURIComponent(s.site_id)}`)"
          >
            <td class="px-3 py-2 font-mono">{{ s.site_id }}</td>
            <td class="px-3 py-2">{{ s.name }}</td>
            <td class="px-3 py-2">{{ s.customer_id }}</td>
            <td class="px-3 py-2">
              <UBadge :color="s.status === 'active' ? 'success' : 'neutral'" variant="subtle" :label="s.status === 'active' ? '啟用' : '暫停'" />
            </td>
            <td class="whitespace-nowrap px-3 py-2">
              {{ formatUsd(s.used_usd) }}／{{ formatUsd(s.quota_usd) }}
              <UBadge v-if="usagePercent(s.used_usd, s.quota_usd) !== null" :color="usageColor(usagePercent(s.used_usd, s.quota_usd))" variant="subtle" :label="`${Math.floor(usagePercent(s.used_usd, s.quota_usd) || 0)}%`" />
              <span v-else class="text-(--ui-text-muted)">（未設額度）</span>
            </td>
            <td class="whitespace-nowrap px-3 py-2">{{ periodText(s) }}</td>
            <td class="px-3 py-2 font-mono">{{ s.anthropic_key_last4 ? `****${s.anthropic_key_last4}` : '未設' }}</td>
            <td class="px-3 py-2">{{ s.has_token ? '已設' : '未設' }}</td>
          </tr>
          <tr v-if="!loading && !sites.length">
            <td colspan="8" class="px-3 py-8 text-center text-(--ui-text-muted)">尚無站台</td>
          </tr>
        </tbody>
      </table>
    </div>

    <UModal v-model:open="createOpen" title="新增站台">
      <template #body>
        <form id="aiSiteCreate" class="space-y-3" @submit.prevent="submitCreate">
          <UFormField label="站台代號" hint="小寫英數與 -，2–40 字" :error="form.site_id && !idValid ? '格式不正確' : undefined">
            <UInput v-model="form.site_id" autocomplete="off" class="w-full" />
          </UFormField>
          <UFormField label="名稱"><UInput v-model="form.name" class="w-full" /></UFormField>
          <UFormField label="客戶ID"><UInput v-model="form.customer_id" class="w-full" /></UFormField>
        </form>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton variant="ghost" color="neutral" label="取消" @click="() => { createOpen = false }" />
          <UButton type="submit" form="aiSiteCreate" label="新增" :loading="creating" :disabled="!idValid || creating" />
        </div>
      </template>
    </UModal>

    <AiUsageExportDialog v-model:open="exportOpen" :sites="sites" />
  </div>
</template>

<script setup lang="ts">
import type { AiSite } from '../../../../shared/types'
import { formatUsd, periodFromApi, usageColor, usagePercent } from '../../../utils/aiDates'

const svc = useAiSites()
const sites = ref<AiSite[]>([])
const loading = ref(true)
const exportOpen = ref(false)
const createOpen = ref(false)
const creating = ref(false)
const form = reactive({ site_id: '', name: '', customer_id: '' })
const idValid = computed(() => /^[a-z0-9][a-z0-9-]{1,39}$/.test(form.site_id))

function periodText(s: AiSite): string {
  const p = periodFromApi(s.period_start, s.period_end)
  return p.start && p.end ? `${p.start}～${p.end}` : '未設'
}

async function load() {
  loading.value = true
  try {
    sites.value = await svc.list()
  }
  catch { /* useApi 已顯示錯誤 */ }
  finally {
    loading.value = false
  }
}

function openCreate() {
  Object.assign(form, { site_id: '', name: '', customer_id: '' })
  createOpen.value = true
}

async function submitCreate() {
  if (!idValid.value) return
  creating.value = true
  try {
    const s = await svc.create({ site_id: form.site_id, name: form.name.trim(), customer_id: form.customer_id.trim() })
    createOpen.value = false
    await navigateTo(`/ai/sites/${encodeURIComponent(s.site_id)}`)
  }
  catch { /* 已提示 */ }
  finally {
    creating.value = false
  }
}

onMounted(load)
useHead({ title: 'AI 站台 - ES Console' })
</script>

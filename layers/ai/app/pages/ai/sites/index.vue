<!-- AI 服務 › 站台列表 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">AI 站台</h1>
        <span class="sc-soft">{{ loading ? '' : `共 ${sites.length} 個` }}</span>
      </div>
      <div class="sc-page-head-actions">
        <UButton icon="i-lucide-download" variant="outline" color="neutral" label="匯出用量 CSV" @click="() => { exportOpen = true }" />
        <UButton icon="i-lucide-plus" label="新增站台" @click="openCreate" />
      </div>
    </div>

    <div class="sc-table-wrap">
      <table class="sc-table">
        <thead>
          <tr>
            <th>站台ID</th>
            <th>名稱</th>
            <th>客戶ID</th>
            <th>狀態</th>
            <th>本月已用／每月額度</th>
            <th>合約期間</th>
            <th>金鑰</th>
            <th>授權碼</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="s in sites"
            :key="s.site_id"
            class="cursor-pointer"
            @click="navigateTo(`/ai/sites/${encodeURIComponent(s.site_id)}`)"
          >
            <td><span class="sc-code">{{ s.site_id }}</span></td>
            <td class="sc-nowrap"><span class="sc-name-main">{{ s.name }}</span></td>
            <td class="sc-soft">{{ s.customer_id || '—' }}</td>
            <td>
              <span class="sc-badge" :class="s.status === 'active' ? 'sc-badge-brand' : 'sc-badge-neutral'">{{ s.status === 'active' ? '啟用' : '暫停' }}</span>
            </td>
            <td class="sc-nowrap">
              <span class="sc-money">{{ formatUsd(s.used_usd) }}</span><span class="sc-muted">／{{ formatUsd(s.quota_usd) }}</span>
              <span v-if="usagePercent(s.used_usd, s.quota_usd) !== null" class="sc-badge ml-2" :class="badgeClass(usageColor(usagePercent(s.used_usd, s.quota_usd)))">{{ Math.floor(usagePercent(s.used_usd, s.quota_usd) || 0) }}%</span>
              <span v-else class="sc-muted ml-2">未設額度</span>
            </td>
            <td class="sc-nowrap sc-soft">{{ periodText(s) }}</td>
            <td><span v-if="s.anthropic_key_last4" class="sc-code">****{{ s.anthropic_key_last4 }}</span><span v-else class="sc-muted">未設</span></td>
            <td><span class="sc-badge" :class="s.has_token ? 'sc-badge-brand' : 'sc-badge-neutral'">{{ s.has_token ? '已設' : '未設' }}</span></td>
          </tr>
          <tr v-if="!loading && !sites.length">
            <td colspan="8" class="py-8 text-center sc-soft">尚無站台</td>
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
const badgeClass = (c: 'success' | 'warning' | 'error') => ({ success: 'sc-badge-brand', warning: 'sc-badge-amber', error: 'sc-badge-rose' })[c]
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

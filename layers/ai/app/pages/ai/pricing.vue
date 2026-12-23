<!-- AI 服務 › 訂價參考：ES 內部用來決定每個客戶每月給多少額度 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">訂價參考</h1>
        <span class="sc-soft">費用是依 token 用量估算的成本（美金）</span>
      </div>
      <div class="sc-page-head-actions flex flex-wrap items-end gap-2">
        <UFormField label="起"><UInput v-model="from" type="month" /></UFormField>
        <UFormField label="迄"><UInput v-model="to" type="month" /></UFormField>
        <UButton variant="outline" color="neutral" label="查詢" :loading="loading" @click="load" />
      </div>
    </div>

    <template v-if="report">
      <section class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">每個功能一次多少錢</h2></div>
        <div class="overflow-x-auto">
          <table class="sc-table">
            <thead>
              <tr>
                <th>功能</th><th class="sc-th-right">次數</th><th class="sc-th-right">總費用</th>
                <th class="sc-th-right">平均每次</th><th class="sc-th-right" title="把每次費用由低到高排，第 90% 那一次的費用">貴的 10%（P90）</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="k in report.kinds" :key="k.kind">
                <td>{{ kindLabel(k.kind) }} <span class="sc-code sc-muted">{{ k.kind }}</span></td>
                <td class="sc-td-right sc-num">{{ k.calls }}</td>
                <td class="sc-td-right sc-money">{{ formatUsd(k.cost_usd) }}</td>
                <td class="sc-td-right sc-money">{{ formatCost(k.avg_usd) }}</td>
                <td class="sc-td-right sc-money">{{ formatCost(k.p90_usd) }}</td>
              </tr>
              <tr v-if="!report.kinds.length"><td colspan="5" class="py-6 text-center sc-soft">這段期間沒有用量</td></tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">每個站台每月花多少</h2></div>
        <div class="overflow-x-auto">
          <table class="sc-table">
            <thead>
              <tr>
                <th>站台</th>
                <th v-for="m in report.months" :key="m" class="sc-th-right">{{ m }}</th>
                <th class="sc-th-right" title="只算落在合約期間內的月份">平均每月</th>
                <th class="sc-th-right">每月額度</th>
                <th class="sc-th-right">平均／額度</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="s in report.sites" :key="s.site_id">
                <td class="sc-nowrap">
                  <NuxtLink v-if="s.name" :to="`/ai/sites/${encodeURIComponent(s.site_id)}`" class="sc-name-main">{{ s.name }}</NuxtLink>
                  <span v-else class="sc-muted">（已刪除）</span>
                  <span class="sc-code sc-muted ml-2">{{ s.site_id }}</span>
                </td>
                <td v-for="m in s.months" :key="m.month" class="sc-td-right sc-money" :class="{ 'sc-muted': !m.contract }" :title="m.contract ? '' : '不在合約期間內'">{{ formatUsd(m.cost_usd) }}</td>
                <td class="sc-td-right sc-money">{{ formatUsd(s.avg_month_usd) }}</td>
                <td class="sc-td-right sc-money">{{ formatUsd(s.quota_usd) }}</td>
                <td class="sc-td-right">
                  <span v-if="usagePercent(s.avg_month_usd, s.quota_usd) !== null" class="sc-badge" :class="badgeClass(usageColor(usagePercent(s.avg_month_usd, s.quota_usd)))">{{ Math.floor(usagePercent(s.avg_month_usd, s.quota_usd) || 0) }}%</span>
                  <span v-else class="sc-muted">未設額度</span>
                </td>
              </tr>
              <tr v-if="!report.sites.length"><td :colspan="report.months.length + 4" class="py-6 text-center sc-soft">沒有站台</td></tr>
            </tbody>
          </table>
        </div>
        <p class="sc-card-body sc-soft">灰色的月份不在合約期間內，不算進平均。本月還沒過完，平均會偏低。</p>
      </section>
    </template>
    <p v-else-if="!loading" class="sc-soft">讀不到訂價資料。</p>
  </div>
</template>

<script setup lang="ts">
import type { AiPricing } from '../../../shared/types'
import { formatUsd, usageColor, usagePercent } from '../../utils/aiDates'
import { kindLabel } from '../../utils/aiKinds'

const svc = useAiSites()
const report = ref<AiPricing | null>(null)
const loading = ref(false)

// 預設含本月在內的近 3 個月（台北）
const now = new Date(Date.now() + 8 * 3600_000)
const to = ref(now.toISOString().slice(0, 7))
const from = ref(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)).toISOString().slice(0, 7))

// 單次費用常常不到一分錢，多留兩位
function formatCost(n: number): string {
  return `$${(Number(n) || 0).toFixed(4)}`
}

const badgeClass = (c: 'success' | 'warning' | 'error') => ({ success: 'sc-badge-brand', warning: 'sc-badge-amber', error: 'sc-badge-rose' })[c]

async function load() {
  if (!/^\d{4}-\d{2}$/.test(from.value) || !/^\d{4}-\d{2}$/.test(to.value) || from.value > to.value) return
  loading.value = true
  try {
    report.value = await svc.pricing(from.value, to.value)
  }
  catch { report.value = null }
  finally { loading.value = false }
}

onMounted(load)
useHead({ title: '訂價參考 - AI 服務 - ES Console' })
</script>

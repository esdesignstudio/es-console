<!-- 臘腸狗 MCP › schema 計畫核准頁（AI 提出計畫後給 PM 的連結） -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">schema 改動計畫</h1>
        <span class="sc-code">{{ planId }}</span>
        <span v-if="plan" class="sc-badge" :class="STATUS[plan.status].badge">{{ STATUS[plan.status].label }}</span>
      </div>
    </div>

    <p v-if="loading" class="sc-soft">載入中…</p>
    <p v-else-if="!plan" class="sc-soft">找不到這個計畫。請確認連結是否完整，或請 AI 重新提出。</p>
    <div v-else class="plan-grid">
      <section class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">對象</h2></div>
        <div class="sc-card-body">
          <dl class="plan-dl">
            <dt>站台</dt>
            <dd>
              <template v-if="plan.site">
                {{ plan.site.name }} <span class="sc-code">{{ plan.site.key }}</span>
                <span class="sc-badge" :class="plan.site.env === 'prod' ? 'sc-badge-rose' : 'sc-badge-sky'">{{ plan.site.env === 'prod' ? '正式' : '測試' }}</span>
              </template>
              <span v-else class="sc-soft">（站台已不存在）</span>
            </dd>
            <dt>對象</dt>
            <dd>{{ KIND[plan.kind] }} <span class="sc-code">{{ plan.contentId }}</span></dd>
            <dt>受影響的頁面</dt>
            <dd>{{ plan.affected.pages === null ? '—' : `${plan.affected.pages} 頁` }}<span class="sc-soft">（{{ plan.affected.note }}）</span></dd>
            <dt>提出者</dt>
            <dd>{{ plan.proposer.name || '—' }}</dd>
            <dt>到期</dt>
            <dd>{{ untilText(plan.expiresAt) }}<span class="sc-soft">（建立後 30 分鐘內要核准並執行）</span></dd>
          </dl>
        </div>
      </section>

      <section class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">新增的 key</h2></div>
        <div class="sc-card-body">
          <ul v-if="plan.summary.addedKeys.length" class="plan-keys">
            <li v-for="k in plan.summary.addedKeys" :key="k"><span class="sc-code">{{ k }}</span></li>
          </ul>
          <p v-else class="sc-soft">{{ plan.summary.reorders.length ? '沒有新增，只有調整順序。' : '沒有新增欄位或區塊。' }}</p>
          <dl v-if="plan.taxonomy" class="plan-dl plan-tax">
            <dt>名稱</dt><dd>{{ nameText(plan.taxonomy.name) }}</dd>
            <dt>綁定集合</dt><dd>{{ plan.taxonomy.related.join('、') }}</dd>
            <dt>複製自</dt><dd><span class="sc-code">{{ plan.taxonomy.cloneFrom }}</span></dd>
            <dt>可選數量</dt><dd>{{ plan.taxonomy.maxSelectable === 0 ? '不限' : plan.taxonomy.maxSelectable }}</dd>
            <dt>層級</dt><dd>{{ plan.taxonomy.layer }}</dd>
          </dl>
        </div>
      </section>

      <section v-if="plan.summary.rename" class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">改頁面名稱</h2></div>
        <div class="sc-card-body grid gap-2">
          <p class="sc-soft">後台側欄與內容清單顯示的名稱，不影響欄位與內容。</p>
          <p>改動前：{{ nameText(plan.summary.rename.before) }}</p>
          <p>改動後：<strong>{{ nameText(plan.summary.rename.after) }}</strong></p>
        </div>
      </section>

      <section v-if="plan.summary.blockFieldCounts.length" class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">各區塊欄位數</h2></div>
        <div class="sc-table-wrap">
          <table class="sc-table">
            <thead>
              <tr><th class="sc-th-left">位置</th><th class="sc-th-left">區塊</th><th class="sc-th-right">改動前</th><th class="sc-th-right">改動後</th></tr>
            </thead>
            <tbody>
              <tr v-for="row in plan.summary.blockFieldCounts" :key="`${row.location}.${row.blockKey}`">
                <td>{{ row.location }}</td>
                <td><span class="sc-code">{{ row.blockKey }}</span></td>
                <td class="sc-td-right sc-num">{{ row.before }}</td>
                <td class="sc-td-right sc-num">
                  {{ row.after }}
                  <span v-if="row.after !== row.before" class="sc-badge sc-badge-brand">+{{ row.after - row.before }}</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-if="plan.summary.reorders.length" class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">順序調整</h2></div>
        <div class="sc-card-body grid gap-3">
          <div v-for="(r, i) in plan.summary.reorders" :key="i">
            <p class="sc-soft">{{ r.location }}{{ r.blockKey ? ` › ${r.blockKey}` : '' }}</p>
            <p>改動前：<span class="sc-code">{{ r.before.join(' → ') }}</span></p>
            <p>改動後：<span class="sc-code">{{ r.after.join(' → ') }}</span></p>
          </div>
        </div>
      </section>

      <section class="sc-card">
        <div class="sc-card-head"><h2 class="sc-card-title">核准</h2></div>
        <div class="sc-card-body grid gap-3">
          <p v-if="plan.status === 'proposed'" class="sc-soft">核准後，回到 AI 對話告訴它「已核准」，AI 才會執行。執行前 console 會先備份目前的 schema。</p>
          <p v-if="plan.blockedReason && plan.status === 'proposed'" class="sc-soft">{{ plan.blockedReason }}</p>
          <p v-if="plan.error">{{ plan.error }}</p>
          <p v-if="plan.status === 'executing' && !plan.possiblyInterrupted" class="sc-soft">執行中，通常幾秒到一兩分鐘就會完成，完成後重新整理這一頁看結果。</p>
          <p v-if="plan.possiblyInterrupted" class="sc-soft">這個計畫停在「執行中」超過 5 分鐘，執行可能中斷了，schema 可能處於改到一半的狀態。請到後台確認，必要時用下面的備份還原。</p>
          <p v-if="plan.backupId" class="sc-soft">執行前的備份：<span class="sc-code">{{ plan.backupId }}</span></p>
          <div class="flex flex-wrap gap-2">
            <UButton label="核准" :loading="busy === 'approve'" :disabled="!plan.canApprove || !!busy" @click="decide(true)" />
            <UButton label="拒絕" variant="outline" color="neutral" :loading="busy === 'reject'" :disabled="!plan.canReject || !!busy" @click="decide(false)" />
            <UButton
              v-if="plan.backupId && plan.status !== 'proposed' && (plan.status !== 'executing' || plan.possiblyInterrupted)" label="用備份還原" variant="outline" color="warning"
              :loading="busy === 'restore'" :disabled="!!busy" @click="restore"
            />
          </div>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { SchemaPlanKind, SchemaPlanStatus, SchemaPlanView } from '../../../../shared/types'
import { untilText } from '../../../utils/dcsnTime'

const STATUS: Record<SchemaPlanStatus, { label: string, badge: string }> = {
  proposed: { label: '等待核准', badge: 'sc-badge-amber' },
  approved: { label: '已核准，等 AI 執行', badge: 'sc-badge-sky' },
  rejected: { label: '已拒絕', badge: 'sc-badge-neutral' },
  executing: { label: '執行中', badge: 'sc-badge-violet' },
  executed: { label: '已執行', badge: 'sc-badge-brand' },
  failed: { label: '執行失敗', badge: 'sc-badge-rose' },
}
const KIND: Record<SchemaPlanKind, string> = { single: '單頁', collection: '集合', category: '新的分類（taxonomy）' }

const route = useRoute()
const planId = computed(() => String(route.params.id))
const svc = useDcsn()
const toast = useToast()
const { confirm } = useConfirm()
const plan = ref<SchemaPlanView | null>(null)
const loading = ref(true)
const busy = ref<'' | 'approve' | 'reject' | 'restore'>('')

function nameText(v: unknown): string {
  if (typeof v === 'string') return v
  if (v && typeof v === 'object') return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}：${String(x)}`).join('、')
  return ''
}

onMounted(async () => {
  try { plan.value = await svc.getPlan(planId.value) }
  catch { plan.value = null }
  finally { loading.value = false }
})

async function decide(approve: boolean) {
  busy.value = approve ? 'approve' : 'reject'
  try {
    plan.value = approve ? await svc.approvePlan(planId.value) : await svc.rejectPlan(planId.value)
    toast.add({ title: approve ? '已核准，請回到 AI 對話告訴它已核准' : '已拒絕', color: 'success' })
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}

async function restore() {
  if (!plan.value?.backupId) return
  const ok = await confirm({ title: '用備份還原？', message: `會把 ${plan.value.contentId} 的 schema 整份換回備份 ${plan.value.backupId} 的內容（還原前會再備份一次現況）。`, confirmText: '還原', color: 'warning' })
  if (!ok) return
  busy.value = 'restore'
  try {
    await svc.restoreSchemaBackup(plan.value.backupId)
    toast.add({ title: '已還原，讀回確認和備份相同', color: 'success' })
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}
</script>

<style scoped>
.plan-grid { display: grid; gap: 1rem; max-width: 56rem; }
.plan-dl { display: grid; grid-template-columns: 7rem 1fr; gap: 0.5rem 1rem; }
.plan-dl dt { color: var(--sc-text-3); }
.plan-keys { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.plan-tax { margin-top: 1rem; }
</style>

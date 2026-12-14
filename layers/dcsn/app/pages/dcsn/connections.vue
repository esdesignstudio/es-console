<!-- 臘腸狗 › 我的連線 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">我的連線</h1>
        <span class="sc-soft">{{ loading ? '' : `共 ${items.length} 個` }}</span>
      </div>
    </div>

    <div class="sc-table-wrap">
      <table class="sc-table">
        <thead>
          <tr>
            <th>AI 工具</th>
            <th>連線時間</th>
            <th>最近使用</th>
            <th>到期（需重新授權）</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in items" :key="c.grantId">
            <td class="sc-nowrap"><span class="sc-name-main">{{ c.clientName }}</span></td>
            <td class="sc-nowrap">{{ timeText(c.createdAt) }}</td>
            <td class="sc-nowrap">{{ c.lastUsedAt ? timeText(c.lastUsedAt) : '尚未使用' }}</td>
            <td class="sc-nowrap">{{ c.expiresAt ? timeText(c.expiresAt) : '—' }}</td>
            <td class="text-right">
              <UButton size="sm" variant="outline" color="neutral" label="中斷連線" :loading="busy === c.grantId" :disabled="!!busy" @click="revoke(c)" />
            </td>
          </tr>
          <tr v-if="!loading && !items.length">
            <td colspan="5" class="py-8 text-center sc-soft">目前沒有連線。第一次使用請看 <NuxtLink to="/dcsn/guide" class="underline">使用說明</NuxtLink>。</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { ConnectionView } from '../../../shared/types'

const svc = useDcsn()
const toast = useToast()
const { confirm } = useConfirm()
const items = ref<ConnectionView[]>([])
const loading = ref(true)
const busy = ref('')

const timeText = (iso: string) =>
  new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))

async function load() {
  loading.value = true
  try { items.value = await svc.listConnections() }
  catch { /* useApi 已顯示錯誤 */ }
  finally { loading.value = false }
}

async function revoke(c: ConnectionView) {
  const ok = await confirm({ title: '中斷連線？', message: `「${c.clientName}」會立刻失去存取權限，之後要重新授權才能使用。`, confirmText: '中斷連線', color: 'warning' })
  if (!ok) return
  busy.value = c.grantId
  try {
    await svc.revokeConnection(c.grantId)
    toast.add({ title: '已中斷連線', color: 'success' })
    await load()
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}

onMounted(load)
</script>

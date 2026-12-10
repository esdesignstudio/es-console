<!-- 臘腸狗 › 所有連線（只給管理員：NUXT_DCSN_ADMIN_SUBS 名單內的人）。PM 停用或離職時在這裡撤銷他的連線。 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">所有連線</h1>
        <span v-if="isAdmin" class="sc-soft">{{ loading ? '' : `共 ${items.length} 個` }}</span>
      </div>
    </div>

    <div v-if="isAdmin === false" class="sc-card">
      <div class="sc-card-body">
        <p>沒有權限：只有臘腸狗管理員可以查看所有人的連線。</p>
        <p class="sc-soft">要撤銷自己的連線，請到「我的連線」。需要管理員權限請找 Les。</p>
      </div>
    </div>

    <template v-else-if="isAdmin">
      <p class="sc-soft">PM 帳號停用或離職時，在這裡撤銷他名下的連線；撤銷後他的 AI 工具下一次呼叫就會失效，需要重新授權。連線最長 90 天，到期後也要重新授權。</p>
      <div class="sc-table-wrap">
        <table class="sc-table">
          <thead>
            <tr>
              <th>使用者</th>
              <th>AI 工具</th>
              <th>連線時間</th>
              <th>最近使用</th>
              <th>到期</th>
              <th />
            </tr>
          </thead>
          <tbody>
            <tr v-for="c in items" :key="c.grantId">
              <td class="sc-nowrap"><span class="sc-name-main">{{ c.userName || c.sub }}</span></td>
              <td class="sc-nowrap">{{ c.clientName }}</td>
              <td class="sc-nowrap">{{ timeText(c.createdAt) }}</td>
              <td class="sc-nowrap">{{ c.lastUsedAt ? timeText(c.lastUsedAt) : '尚未使用' }}</td>
              <td class="sc-nowrap">{{ c.expiresAt ? timeText(c.expiresAt) : '—' }}</td>
              <td class="text-right">
                <UButton size="sm" variant="outline" color="warning" label="撤銷" :loading="busy === c.grantId" :disabled="!!busy" @click="revoke(c)" />
              </td>
            </tr>
            <tr v-if="!loading && !items.length">
              <td colspan="6" class="py-8 text-center sc-soft">目前沒有連線</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import type { AdminConnectionView } from '../../../shared/types'

const svc = useDcsn()
const toast = useToast()
const { confirm } = useConfirm()
const { isAdmin, refresh } = useDcsnAdmin()
const items = ref<AdminConnectionView[]>([])
const loading = ref(true)
const busy = ref('')

const timeText = (iso: string) =>
  new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))

async function load() {
  loading.value = true
  try { items.value = await svc.listAllConnections() }
  catch { /* useApi 已顯示錯誤 */ }
  finally { loading.value = false }
}

async function revoke(c: AdminConnectionView) {
  const ok = await confirm({
    title: '撤銷這個連線？',
    message: `「${c.userName || c.sub}」的「${c.clientName}」會立刻失去存取權限，之後要他本人在公司網路內重新授權才能使用。這個操作會記在操作紀錄。`,
    confirmText: '撤銷',
    color: 'warning',
  })
  if (!ok) return
  busy.value = c.grantId
  try {
    await svc.adminRevokeConnection(c.grantId)
    toast.add({ title: '已撤銷連線', color: 'success' })
    await load()
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}

onMounted(async () => {
  // 直接開網址時先確認權限；不是管理員就只顯示「沒有權限」，不打列表 API
  if (await refresh()) await load()
  else loading.value = false
})
</script>

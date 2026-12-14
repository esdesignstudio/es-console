<!-- 臘腸狗 MCP › 連線：每個人看與中斷自己的連線；管理員（NUXT_DCSN_ADMIN_SUBS）多一個「所有人」分頁，可以撤銷任何人的連線。
     2026-12-14 Les 決定把原本的「我的連線」「所有連線」合成這一頁；舊網址 /dcsn/all-connections 轉到 ?view=all。 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">連線</h1>
        <span class="sc-soft">{{ loading ? '' : `共 ${rows.length} 個` }}</span>
      </div>
    </div>

    <div v-if="isAdmin" class="c-tabs" role="tablist">
      <button
        v-for="t in tabs" :key="t.value" type="button" role="tab" class="c-tab"
        :class="{ 'c-tab-on': view === t.value }" :aria-selected="view === t.value" @click="setView(t.value)"
      >
        {{ t.label }}
      </button>
    </div>

    <p class="sc-soft">
      <template v-if="view === 'all'">
        PM 帳號停用或離職時，在這裡撤銷他名下的連線；撤銷後他的 AI 工具下一次呼叫就會失效，要本人在公司網路重新授權。撤銷會記在操作紀錄。
      </template>
      <template v-else>
        你授權給 AI 工具的連線。中斷後 AI 就不能再用你的身分操作，要用時重新連接即可。連線 90 天後要重新授權。
      </template>
    </p>

    <div class="sc-table-wrap">
      <table class="sc-table">
        <thead>
          <tr>
            <th v-if="view === 'all'">使用者</th>
            <th>AI 工具</th>
            <th>連線時間</th>
            <th>最近使用</th>
            <th>到期（需重新授權）</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in rows" :key="c.grantId">
            <td v-if="view === 'all'" class="sc-nowrap"><span class="sc-name-main">{{ ownerOf(c) }}</span></td>
            <td class="sc-nowrap"><span :class="view === 'all' ? '' : 'sc-name-main'">{{ c.clientName }}</span></td>
            <td class="sc-nowrap">{{ timeText(c.createdAt) }}</td>
            <td class="sc-nowrap">{{ c.lastUsedAt ? timeText(c.lastUsedAt) : '尚未使用' }}</td>
            <td class="sc-nowrap">{{ c.expiresAt ? timeText(c.expiresAt) : '—' }}</td>
            <td class="text-right">
              <UButton
                size="sm" variant="outline" :color="view === 'all' ? 'warning' : 'neutral'" :label="view === 'all' ? '撤銷' : '中斷連線'"
                :loading="busy === c.grantId" :disabled="!!busy" @click="revoke(c)"
              />
            </td>
          </tr>
          <tr v-if="!loading && !rows.length">
            <td :colspan="view === 'all' ? 6 : 5" class="py-8 text-center sc-soft">
              目前沒有連線<template v-if="view === 'mine'">。第一次使用請看 <NuxtLink to="/dcsn/guide" class="underline">使用說明</NuxtLink>。</template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { AdminConnectionView, ConnectionView } from '../../../shared/types'

type View = 'mine' | 'all'
const tabs: { label: string, value: View }[] = [{ label: '我的', value: 'mine' }, { label: '所有人', value: 'all' }]

const svc = useDcsn()
const toast = useToast()
const route = useRoute()
const router = useRouter()
const { confirm } = useConfirm()
const { isAdmin, refresh } = useDcsnAdmin()

const view = ref<View>('mine')
const rows = ref<(ConnectionView | AdminConnectionView)[]>([])
const loading = ref(true)
const busy = ref('')

const timeText = (iso: string) =>
  new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
const ownerOf = (c: ConnectionView | AdminConnectionView) => ('sub' in c ? (c.userName || c.sub) : '')

async function load() {
  loading.value = true
  try { rows.value = view.value === 'all' ? await svc.listAllConnections() : await svc.listConnections() }
  catch { rows.value = [] /* useApi 已顯示錯誤 */ }
  finally { loading.value = false }
}

function setView(v: View) {
  if (v === view.value) return
  view.value = v
  void router.replace({ query: v === 'all' ? { view: 'all' } : {} })
  void load()
}

async function revoke(c: ConnectionView | AdminConnectionView) {
  const all = view.value === 'all'
  const ok = await confirm(all
    ? { title: '撤銷這個連線？', message: `「${ownerOf(c)}」的「${c.clientName}」會立刻失去存取權限，之後要他本人在公司網路內重新授權才能使用。這個操作會記在操作紀錄。`, confirmText: '撤銷', color: 'warning' }
    : { title: '中斷連線？', message: `「${c.clientName}」會立刻失去存取權限，之後要重新授權才能使用。`, confirmText: '中斷連線', color: 'warning' })
  if (!ok) return
  busy.value = c.grantId
  try {
    await (all ? svc.adminRevokeConnection(c.grantId) : svc.revokeConnection(c.grantId))
    toast.add({ title: all ? '已撤銷連線' : '已中斷連線', color: 'success' })
    await load()
  }
  catch { /* 已提示 */ }
  finally { busy.value = '' }
}

onMounted(async () => {
  // 只有管理員能看「所有人」；不是管理員就算網址帶 ?view=all 也只顯示自己的（API 也會擋）
  const admin = await refresh()
  view.value = admin && route.query.view === 'all' ? 'all' : 'mine'
  await load()
})
</script>

<style scoped>
.c-tabs { display: inline-flex; gap: 2px; padding: 3px; border-radius: var(--sc-radius); background: var(--sc-surface-3); align-self: flex-start; }
.c-tab { padding: 6px 16px; border-radius: 6px; font-size: var(--sc-fs-base); color: var(--sc-text-3); cursor: pointer; }
.c-tab:hover { color: var(--sc-text); }
.c-tab-on { background: var(--sc-surface); color: var(--sc-text); font-weight: 500; box-shadow: var(--sc-shadow-sm); }
.c-tab:focus-visible { outline: 2px solid var(--color-brand-500); outline-offset: 1px; }
</style>

<!-- 臘腸狗 MCP › 授權同意頁（/oauth/authorize 登入後導到這裡） -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left"><h1 class="sc-page-title">連線臘腸狗</h1></div>
    </div>

    <section class="sc-card connect-card">
      <div v-if="loading" class="sc-card-body sc-soft">載入中…</div>
      <div v-else-if="!view" class="sc-card-body">
        <p>這個授權請求已經失效（超過 10 分鐘或已經處理過）。</p>
        <p class="sc-soft">請回到 AI 工具，重新操作一次連線。</p>
      </div>
      <template v-else>
        <div class="sc-card-body grid gap-4">
          <p class="connect-lead">
            允許 <strong>{{ view.clientName }}</strong> 代表你（<strong>{{ view.name }}</strong>）操作臘腸狗？
          </p>
          <p class="sc-soft">授權完成後會回到 <span class="sc-code">{{ view.redirectHost }}</span></p>
          <p v-if="view.replaceCount > 0" class="connect-replace">
            <UIcon name="i-lucide-info" class="size-4 shrink-0" />
            允許後，你之前從 {{ view.clientName }} 建立的 {{ view.replaceCount }} 條連線會自動中斷（換成這一條）。
          </p>
          <div class="flex gap-2">
            <UButton label="允許" :loading="busy === 'allow'" :disabled="!!busy" @click="answer(true)" />
            <UButton label="拒絕" variant="outline" color="neutral" :loading="busy === 'deny'" :disabled="!!busy" @click="answer(false)" />
          </div>
        </div>
        <div class="sc-card-body sc-soft connect-note">
          連上之後，你在家也能讓 AI 讀取內容、寫入測試站。正式站要寫入或發布，要先在公司網路下用 console 打開（一次最長 7 天）；核准 schema、上傳區也要在公司網路下用 console 操作。
        </div>
      </template>
    </section>
  </div>
</template>

<script setup lang="ts">
import type { ConsentRequestView } from '../../../shared/types'

const svc = useDcsn()
const route = useRoute()
const req = String(route.query.req ?? '')
const view = ref<ConsentRequestView | null>(null)
const loading = ref(true)
const busy = ref<'' | 'allow' | 'deny'>('')

onMounted(async () => {
  try {
    if (req) view.value = await svc.getConsentRequest(req)
  }
  catch { /* 失效或不存在：顯示失效說明 */ }
  finally { loading.value = false }
})

async function answer(approve: boolean) {
  busy.value = approve ? 'allow' : 'deny'
  try {
    const { redirectTo } = await svc.consent(req, approve)
    window.location.href = redirectTo
  }
  catch { busy.value = '' }
}
</script>

<style scoped>
.connect-card { max-width: 36rem; }
.connect-lead { font-size: 1.05rem; }
.connect-note { border-top: 1px solid var(--sc-border, rgba(0, 0, 0, 0.08)); font-size: 0.875rem; }
.connect-replace { display: flex; gap: var(--sc-space-2); align-items: flex-start; padding: var(--sc-space-3) var(--sc-space-4); border-radius: var(--sc-radius); background: var(--sc-surface-2); color: var(--sc-text-2); font-size: var(--sc-fs-sm); }
</style>

<!-- 匯出用量 CSV：選月份範圍與站台，按「下載」直接導向 /api/ai/usage.csv。 -->
<template>
  <UModal v-model:open="open" title="匯出用量 CSV">
    <template #body>
      <div class="space-y-4">
        <div class="flex gap-3">
          <UFormField label="起始月份" class="flex-1"><UInput v-model="from" type="month" class="w-full" /></UFormField>
          <UFormField label="結束月份" class="flex-1"><UInput v-model="to" type="month" class="w-full" /></UFormField>
        </div>
        <UFormField label="站台" :hint="selected.length ? `已選 ${selected.length} 個` : '預設全部'">
          <div class="max-h-48 space-y-1 overflow-y-auto rounded-md border border-(--es-border) p-2">
            <label v-for="s in sites" :key="s.site_id" class="flex items-center gap-2 text-sm">
              <input v-model="selected" type="checkbox" :value="s.site_id">
              <span>{{ s.name || s.site_id }}</span>
              <span class="text-(--ui-text-muted)">{{ s.site_id }}</span>
            </label>
            <p v-if="!sites.length" class="text-sm text-(--ui-text-muted)">沒有站台</p>
          </div>
        </UFormField>
        <p v-if="error" class="text-sm text-(--ui-error)">{{ error }}</p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton variant="ghost" color="neutral" label="取消" @click="() => { open = false }" />
        <UButton icon="i-lucide-download" label="下載" :loading="downloading" :disabled="downloading" @click="download" />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import type { AiSite } from '../../shared/types'
import { filenameFromDisposition } from '../utils/download'

defineProps<{ sites: AiSite[] }>()
const open = defineModel<boolean>('open', { default: false })

function thisMonth(): string {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 7)
}
const from = ref(thisMonth())
const to = ref(thisMonth())
const selected = ref<string[]>([]) // 空 = 全部
const error = ref('')
const downloading = ref(false)
const handleError = useApiErrorHandler()

watch(open, (v) => {
  if (v) {
    from.value = to.value = thisMonth()
    selected.value = []
    error.value = ''
  }
})

function download() {
  if (!/^\d{4}-\d{2}$/.test(from.value) || !/^\d{4}-\d{2}$/.test(to.value)) {
    error.value = '請選擇月份'
    return
  }
  if (from.value > to.value) {
    error.value = '起始月份不能晚於結束月份'
    return
  }
  const q = new URLSearchParams({ from: from.value, to: to.value })
  if (selected.value.length) q.set('sites', selected.value.join(','))
  void run(`/api/ai/usage.csv?${q.toString()}`)
}

// 用 fetch 取 blob：401／錯誤走和 useApi 一樣的處理，不會把整個 SPA 導去 JSON 錯誤頁
async function run(url: string) {
  downloading.value = true
  try {
    const res = await $fetch.raw<Blob>(url, { responseType: 'blob' })
    const name = filenameFromDisposition(res.headers.get('content-disposition'))
    const objUrl = URL.createObjectURL(res._data as Blob)
    const a = document.createElement('a')
    a.href = objUrl
    a.download = name
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(objUrl), 1000)
    open.value = false
  }
  catch (e: any) {
    // responseType 是 blob 時錯誤內容也是 Blob，先讀出 JSON 才拿得到伺服器的中文訊息
    let err = e
    if (e?.data instanceof Blob) {
      let data: unknown
      try { data = JSON.parse(await e.data.text()) } catch { /* 用預設訊息 */ }
      err = { statusCode: e.statusCode ?? e.status, data }
    }
    handleError(err)
  }
  finally {
    downloading.value = false
  }
}
</script>

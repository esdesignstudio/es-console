<!-- 臘腸狗 MCP › 上傳區：把檔案丟進來，回 AI 對話說「丟好了」，AI 會把 30 分鐘內丟的檔案傳到站台（7 天後自動刪除）-->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">上傳區</h1>
        <span class="sc-soft">{{ loading ? '' : `共 ${items.length} 個` }}</span>
      </div>
    </div>

    <div class="sc-card mb-4">
      <div class="sc-card-body">
        <div
          class="dcsn-drop"
          :class="{ 'dcsn-drop-active': dragging }"
          role="button"
          tabindex="0"
          @click="picker?.click()"
          @keydown.enter.prevent="picker?.click()"
          @keydown.space.prevent="picker?.click()"
          @dragover.prevent="dragging = true"
          @dragleave.prevent="dragging = false"
          @drop.prevent="onDrop"
        >
          <UIcon name="i-lucide-upload" class="size-6" />
          <p class="sc-name-main">把圖片或 PDF 拖到這裡，或點一下選檔案</p>
          <p class="sc-soft">JPG、PNG、WebP、GIF、SVG、PDF；單檔 20MB 以內，一次最多 10 個，7 天後自動刪除。SVG 只接受一般圖形，含程式、動畫、連結或外部網址的會被拒絕（請改用 PNG）</p>
          <UButton v-if="uploading" loading size="sm" variant="outline" color="neutral" label="上傳中" @click.stop />
        </div>
        <input ref="picker" type="file" class="hidden" multiple accept="image/jpeg,image/png,image/webp,image/gif,image/svg+xml,application/pdf" @change="onPick">
        <p class="sc-name-main mt-3">丟完回到 Claude 對話說「丟好了」，AI 會把你 30 分鐘內丟的檔案放進站台的媒體庫，不用複製代碼。</p>
        <p class="sc-soft mt-1">要用更早丟的檔案，在對話裡說「用代碼 {{ example }} 的圖」。代碼只有你自己能用。</p>
      </div>
    </div>

    <div class="sc-table-wrap">
      <table class="sc-table">
        <thead>
          <tr>
            <th>代碼</th>
            <th>檔名</th>
            <th>大小</th>
            <th>已傳到</th>
            <th>到期</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="d in items" :key="d.code">
            <td class="sc-nowrap"><span class="sc-code">{{ d.code }}</span></td>
            <td><span class="sc-name-main">{{ d.filename }}</span></td>
            <td class="sc-nowrap">{{ sizeText(d.size) }}</td>
            <td>
              <span v-for="k in d.uploadedTo" :key="k" class="sc-code mr-1">{{ k }}</span>
              <span v-if="!d.uploadedTo?.length" class="sc-soft">還沒用</span>
            </td>
            <td class="sc-nowrap">{{ timeText(d.expiresAt) }}</td>
            <td class="text-right">
              <div class="flex items-center justify-end gap-2">
                <UButton size="sm" variant="outline" color="neutral" icon="i-lucide-copy" label="複製代碼" @click="copy(d.code, d.code)" />
                <UButton size="sm" variant="outline" color="neutral" label="複製說法" @click="copy(`用代碼 ${d.code} 的圖`, '說法')" />
              </div>
            </td>
          </tr>
          <tr v-if="!loading && !items.length">
            <td colspan="6" class="py-8 text-center sc-soft">目前沒有檔案</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { DropView } from '../../../shared/types'

const svc = useDcsn()
const toast = useToast()
const items = ref<DropView[]>([])
const loading = ref(true)
const uploading = ref(false)
const dragging = ref(false)
const picker = ref<HTMLInputElement | null>(null)

const example = computed(() => items.value[0]?.code ?? 'ABC234')

const timeText = (iso: string) =>
  new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
const sizeText = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`)

async function load() {
  loading.value = true
  try { items.value = await svc.listDrops() }
  catch { /* useApi 已顯示錯誤 */ }
  finally { loading.value = false }
}

async function upload(files: File[]) {
  if (!files.length || uploading.value) return
  uploading.value = true
  try {
    const made = await svc.uploadDrops(files)
    toast.add({ title: `已上傳 ${made.length} 個檔案`, description: made.map(m => `${m.code}　${m.filename}`).join('\n'), color: 'success' })
    await load()
  }
  catch { /* 已提示 */ }
  finally { uploading.value = false }
}

function onDrop(e: DragEvent) {
  dragging.value = false
  void upload(Array.from(e.dataTransfer?.files ?? []))
}

function onPick(e: Event) {
  const el = e.target as HTMLInputElement
  void upload(Array.from(el.files ?? []))
  el.value = ''
}

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.add({ title: `已複製${what}`, color: 'success' })
  }
  catch {
    toast.add({ title: '複製失敗，請手動選取', color: 'error' })
  }
}

onMounted(load)
</script>

<style scoped>
.dcsn-drop {
  display: flex; flex-direction: column; align-items: center; gap: var(--sc-space-2);
  padding: var(--sc-space-7); text-align: center; cursor: pointer;
  border: 1px dashed var(--sc-border-2); border-radius: 8px;
  color: var(--sc-text-2); background: var(--sc-surface-2, transparent);
}
.dcsn-drop:hover, .dcsn-drop-active { border-color: var(--color-brand-500); background: var(--color-brand-50); }
</style>

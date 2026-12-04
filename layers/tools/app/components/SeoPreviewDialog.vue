<template>
  <UModal
    :open="open"
    title="搜尋與分享預覽"
    :description="page ? decodeUrlText(page.url) : ''"
    :ui="{ content: 'max-w-4xl' }"
    @update:open="$emit('update:open', $event)"
  >
    <template #body>
      <div v-if="!page" class="preview-empty">沒有可預覽的頁面</div>

      <!--
        舊的歷史記錄是在預覽功能上線前存的，report 裡沒有 preview 欄位。
        這跟「頁面抓取失敗」（preview 存在但內容為空）是兩回事，要分開講清楚，
        否則使用者只會看到一張空白卡片，不知道是資料沒有還是網站沒設。
      -->
      <div v-else-if="!page.preview" class="preview-legacy">
        <Icon name="lucide:archive" class="preview-legacy-icon" />
        <div>
          <p class="preview-legacy-title">這筆記錄沒有預覽資料</p>
          <p class="preview-legacy-desc">
            它是在預覽功能上線前建立的。重新對這個網站執行一次檢查，就會有搜尋結果與社群分享預覽。
          </p>
        </div>
      </div>

      <div v-else class="preview-grid">
        <!-- Google 搜尋結果 -->
        <section class="preview-col">
          <header class="preview-col-head">
            <Icon name="lucide:search" class="preview-col-icon" />
            <h3 class="preview-col-title">Google 搜尋結果</h3>
          </header>

          <div class="serp-card">
            <div class="serp-site">
              <img
                v-if="meta.faviconUrl && !faviconFailed"
                :src="meta.faviconUrl"
                class="serp-favicon"
                alt=""
                referrerpolicy="no-referrer"
                @error="faviconFailed = true"
              >
              <span v-else class="serp-favicon serp-favicon-fallback">
                <Icon name="lucide:globe" />
              </span>
              <span class="serp-site-text">
                <span class="serp-site-name">{{ siteName }}</span>
                <span class="serp-breadcrumb">{{ breadcrumb }}</span>
              </span>
            </div>
            <div class="serp-title">{{ serpTitle }}</div>
            <div class="serp-description">{{ serpDescription }}</div>
          </div>

          <ul class="preview-notes">
            <li v-for="note in serpNotes" :key="note.text" :class="`note-${note.tone}`">
              <Icon :name="note.tone === 'warn' ? 'lucide:alert-triangle' : 'lucide:info'" class="note-icon" />
              <span>{{ note.text }}</span>
            </li>
          </ul>
        </section>

        <!-- 社群分享（Facebook / LINE 大圖卡） -->
        <section class="preview-col">
          <header class="preview-col-head">
            <Icon name="lucide:share-2" class="preview-col-icon" />
            <h3 class="preview-col-title">社群分享（Facebook / LINE）</h3>
          </header>

          <div class="og-card">
            <div class="og-image-wrap">
              <img
                v-if="meta.ogImage && !ogImageFailed"
                :src="meta.ogImage"
                class="og-image"
                alt=""
                referrerpolicy="no-referrer"
                @error="ogImageFailed = true"
              >
              <div v-else class="og-image-fallback">
                <Icon name="lucide:image-off" class="og-image-fallback-icon" />
                <span>{{ meta.ogImage ? '圖片載入失敗' : '沒有 og:image' }}</span>
              </div>
            </div>
            <div class="og-body">
              <div class="og-domain">{{ ogDomain }}</div>
              <div class="og-title">{{ ogTitle }}</div>
              <div v-if="ogDescription" class="og-description">{{ ogDescription }}</div>
            </div>
          </div>

          <ul class="preview-notes">
            <li v-for="note in ogNotes" :key="note.text" :class="`note-${note.tone}`">
              <Icon :name="note.tone === 'warn' ? 'lucide:alert-triangle' : 'lucide:info'" class="note-icon" />
              <span>{{ note.text }}</span>
            </li>
          </ul>
        </section>
      </div>

      <section v-if="page && page.preview" class="preview-sd">
        <div class="preview-sd-head">
          <h4 class="preview-raw-title">結構化資料（JSON-LD）</h4>
          <span class="preview-sd-count">
            原始 HTML 中偵測到 {{ structuredData.totalBlocks }} 個區塊
            <template v-if="structuredData.totalBlocks > jsonLdBlocks.length">
              （僅顯示前 {{ jsonLdBlocks.length }} 個）
            </template>
          </span>
        </div>

        <div v-if="detectedTypes.length" class="sd-chips">
          <span v-for="type in detectedTypes" :key="type" class="sd-chip">{{ type }}</span>
        </div>

        <p v-if="brokenBlockCount" class="sd-broken">
          <Icon name="lucide:alert-triangle" class="note-icon" />
          有 {{ brokenBlockCount }} 個區塊的 JSON 格式錯誤，Google 會整塊忽略。
        </p>

        <p class="sd-caveat">
          <Icon name="lucide:info" class="note-icon" />
          此檢查讀的是未執行 JavaScript 的原始 HTML；透過 GTM 或前端動態注入的結構化資料不會出現在這裡。
        </p>

        <details v-for="(block, i) in jsonLdBlocks" :key="i" class="sd-block">
          <summary class="sd-block-summary">
            <span class="sd-block-index">#{{ i + 1 }}</span>
            <span>{{ block.types.join('、') || '（無 @type）' }}</span>
            <span v-if="block.parseError" class="sd-block-error">解析失敗：{{ block.parseError }}</span>
          </summary>
          <pre class="sd-block-code">{{ prettyJson(block.raw) }}<template v-if="block.rawTruncated">
… （內容過長已截斷）</template></pre>
        </details>
      </section>

      <section v-if="page && page.preview" class="preview-raw">
        <h4 class="preview-raw-title">實際讀到的標籤內容</h4>
        <table class="preview-raw-table">
          <tbody>
            <tr v-for="row in rawRows" :key="row.label">
              <th>{{ row.label }}</th>
              <td :class="{ 'raw-empty': !row.value }">{{ row.value || '（未設定）' }}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </template>

    <template #footer>
      <div class="modal-footer">
        <UButton
          v-if="page"
          variant="ghost"
          color="neutral"
          icon="lucide:external-link"
          :to="page.url"
          target="_blank"
          rel="noopener"
        >
          開啟頁面
        </UButton>
        <UButton variant="outline" color="neutral" @click="$emit('update:open', false)">關閉</UButton>
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
import type { PageCheckResult, PagePreviewMeta } from '../../shared/seoCheck'
import { decodeUrlForDisplay } from '../utils/urlDisplay'

const props = defineProps<{ open: boolean; page: PageCheckResult | null }>()
defineEmits<{ 'update:open': [boolean] }>()

// Google 以像素寬度截斷，實務上 SEO 工具都用字元數近似；這裡取常見的建議上限。
const SERP_TITLE_MAX = 60
const SERP_DESCRIPTION_MAX = 155

const EMPTY_META: PagePreviewMeta = {
  title: '', description: '', canonical: '', faviconUrl: '',
  ogTitle: '', ogDescription: '', ogImage: '', ogSiteName: '', ogUrl: '', ogType: '',
  structuredData: { blocks: [], breadcrumb: [], totalBlocks: 0 },
}

const faviconFailed = ref(false)
const ogImageFailed = ref(false)

// 換一頁預覽時要把載入失敗狀態清掉，否則上一頁圖掛掉會連累下一頁。
watch(() => props.page?.url, () => {
  faviconFailed.value = false
  ogImageFailed.value = false
})

const meta = computed<PagePreviewMeta>(() => props.page?.preview ?? EMPTY_META)

const decodeUrlText = decodeUrlForDisplay

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text
}

const pageUrl = computed(() => {
  try {
    return new URL(props.page?.url || '')
  } catch {
    return null
  }
})

const hostname = computed(() => pageUrl.value?.hostname.replace(/^www\./, '') || '')

const siteName = computed(() => meta.value.ogSiteName || hostname.value)

const structuredData = computed(() => meta.value.structuredData ?? EMPTY_META.structuredData!)

/**
 * Google 顯示的是麵包屑而不是完整網址，而且**有 BreadcrumbList 結構化資料時會優先採用它**，
 * 只有沒有的時候才退回用網址路徑推斷。這兩種來源結果常常不一樣，所以下方會標示是哪一種。
 */
const breadcrumbFromSchema = computed(() => structuredData.value.breadcrumb)

const breadcrumb = computed(() => {
  const u = pageUrl.value
  if (!u) return props.page?.url || ''
  const names = breadcrumbFromSchema.value
  if (names.length) return [u.hostname, ...names].join(' › ')
  const segments = u.pathname.split('/').filter(Boolean).map(decodeUrlText)
  return [u.hostname, ...segments].join(' › ')
})

// Google 用 <title>；沒有的話它會自己從內文湊一個，這裡誠實標示無法預覽。
const serpTitle = computed(() =>
  meta.value.title ? truncate(meta.value.title, SERP_TITLE_MAX) : '（缺少 title，Google 會自行產生標題）'
)

const serpDescription = computed(() =>
  meta.value.description
    ? truncate(meta.value.description, SERP_DESCRIPTION_MAX)
    : '（缺少 meta description，Google 會自行從頁面內文擷取摘要）'
)

interface PreviewNote { text: string; tone: 'warn' | 'info' }

const serpNotes = computed<PreviewNote[]>(() => {
  const notes: PreviewNote[] = []
  const { title, description } = meta.value

  if (!title) notes.push({ text: '缺少 <title>，搜尋結果標題不可控。', tone: 'warn' })
  else if (title.length > SERP_TITLE_MAX) notes.push({ text: `標題 ${title.length} 字元，超過 ${SERP_TITLE_MAX} 字元會被截斷。`, tone: 'warn' })
  else if (title.length < 10) notes.push({ text: `標題只有 ${title.length} 字元，建議至少 10 字元。`, tone: 'warn' })

  if (!description) notes.push({ text: '缺少 meta description，摘要由 Google 自行擷取。', tone: 'warn' })
  else if (description.length > SERP_DESCRIPTION_MAX) notes.push({ text: `描述 ${description.length} 字元，超過 ${SERP_DESCRIPTION_MAX} 字元會被截斷。`, tone: 'warn' })

  notes.push(breadcrumbFromSchema.value.length
    ? { text: '麵包屑取自 BreadcrumbList 結構化資料（與 Google 一致）。', tone: 'info' }
    : { text: '沒有 BreadcrumbList，麵包屑是依網址路徑推斷，實際顯示可能不同。', tone: 'info' })

  return notes
})

// Facebook / LINE 的 fallback 順序：og:title 沒有就退回 <title>，og:description 退回 meta description。
const ogTitle = computed(() => meta.value.ogTitle || meta.value.title || decodeUrlText(props.page?.url || ''))
const ogDescription = computed(() => meta.value.ogDescription || meta.value.description)

const ogDomain = computed(() => {
  if (!meta.value.ogUrl) return hostname.value.toUpperCase()
  try {
    return new URL(meta.value.ogUrl).hostname.replace(/^www\./, '').toUpperCase()
  } catch {
    return hostname.value.toUpperCase()
  }
})

const ogNotes = computed<PreviewNote[]>(() => {
  const notes: PreviewNote[] = []
  const { ogTitle: rawOgTitle, ogDescription: rawOgDescription, ogImage, ogUrl } = meta.value

  if (!ogImage) notes.push({ text: '缺少 og:image，分享時不會有大圖（建議 1200×630）。', tone: 'warn' })
  else if (ogImageFailed.value) notes.push({ text: 'og:image 無法載入，社群平台抓圖可能也會失敗。', tone: 'warn' })

  if (!rawOgTitle) notes.push({ text: '缺少 og:title，已改用 <title> 預覽（實際結果由各平台決定）。', tone: 'warn' })
  if (!rawOgDescription) notes.push({ text: '缺少 og:description，已改用 meta description 預覽。', tone: 'warn' })
  if (!ogUrl) notes.push({ text: '缺少 og:url，分享網址以實際連結為準。', tone: 'info' })

  if (!notes.length) notes.push({ text: 'og:title / og:description / og:image 都有設定。', tone: 'info' })
  return notes
})

const jsonLdBlocks = computed(() => structuredData.value.blocks)
const brokenBlockCount = computed(() => jsonLdBlocks.value.filter((b) => b.parseError).length)

/** 依 @type 出現順序去重，做成 chips。 */
const detectedTypes = computed(() => [...new Set(jsonLdBlocks.value.flatMap((b) => b.types))])

function prettyJson(raw: string): string {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    // 解析失敗的區塊照原樣顯示——那正是使用者需要看到的東西。
    return raw
  }
}

const rawRows = computed(() => {
  const m = meta.value
  return [
    { label: 'title', value: m.title },
    { label: 'meta description', value: m.description },
    { label: 'canonical', value: decodeUrlText(m.canonical) },
    { label: 'og:title', value: m.ogTitle },
    { label: 'og:description', value: m.ogDescription },
    { label: 'og:image', value: decodeUrlText(m.ogImage) },
    { label: 'og:url', value: decodeUrlText(m.ogUrl) },
    { label: 'og:site_name', value: m.ogSiteName },
    { label: 'og:type', value: m.ogType },
  ]
})
</script>

<style scoped>
.preview-empty {
  padding: var(--sc-space-6);
  text-align: center;
  color: var(--sc-text-3);
  font-size: var(--sc-fs-md);
}

.preview-legacy {
  display: flex;
  align-items: flex-start;
  gap: var(--sc-space-3);
  padding: var(--sc-space-5);
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius-lg);
  background: var(--sc-surface-2);
}

.preview-legacy-icon {
  width: 1.25rem;
  height: 1.25rem;
  flex-shrink: 0;
  margin-top: 0.125rem;
  color: var(--sc-text-3);
}

.preview-legacy-title {
  font-size: var(--sc-fs-md);
  font-weight: 600;
  color: var(--sc-text);
  margin-bottom: var(--sc-space-1);
}

.preview-legacy-desc {
  font-size: var(--sc-fs-sm);
  line-height: 1.5;
  color: var(--sc-text-2);
}

.preview-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--sc-space-6);
}

@media (max-width: 1100px) {
  .preview-grid { grid-template-columns: 1fr; }
}

.preview-col {
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-3);
  min-width: 0;
}

.preview-col-head {
  display: flex;
  align-items: center;
  gap: var(--sc-space-2);
}

.preview-col-icon {
  width: 1rem;
  height: 1rem;
  color: var(--sc-text-3);
}

.preview-col-title {
  font-size: var(--sc-fs-sm);
  font-weight: 600;
  color: var(--sc-text-2);
}

/* Google / Facebook 的預覽卡刻意用它們自己的配色（這是在「模擬外部畫面」，
   不是本站 UI），因此這一小段是唯一允許寫死顏色的地方。dark 版另外覆蓋。 */
.serp-card,
.og-card {
  --preview-bg: #ffffff;
  --preview-border: #dadce0;
  --preview-strong: #202124;
  --preview-muted: #4d5156;
  --preview-link: #1a0dab;
  --preview-fill: #f0f0f0;
}

.dark .serp-card,
.dark .og-card {
  --preview-bg: #202124;
  --preview-border: #3c4043;
  --preview-strong: #e8eaed;
  --preview-muted: #bdc1c6;
  --preview-link: #8ab4f8;
  --preview-fill: #303134;
}

.serp-card {
  background: var(--preview-bg);
  border: 1px solid var(--preview-border);
  border-radius: var(--sc-radius-lg);
  padding: var(--sc-space-4);
  font-family: arial, sans-serif;
}

.serp-site {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.375rem;
}

.serp-favicon {
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 50%;
  border: 1px solid var(--preview-border);
  object-fit: contain;
  background: var(--preview-bg);
  padding: 0.25rem;
  flex-shrink: 0;
}

.serp-favicon-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--preview-muted);
}

.serp-site-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.3;
}

.serp-site-name {
  font-size: 0.875rem;
  color: var(--preview-strong);
}

.serp-breadcrumb {
  font-size: 0.75rem;
  color: var(--preview-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.serp-title {
  font-size: 1.25rem;
  line-height: 1.3;
  color: var(--preview-link);
  margin-bottom: 0.1875rem;
  overflow-wrap: anywhere;
}

.serp-description {
  font-size: 0.875rem;
  line-height: 1.58;
  color: var(--preview-muted);
  overflow-wrap: anywhere;
}

.og-card {
  border: 1px solid var(--preview-border);
  border-radius: var(--sc-radius);
  overflow: hidden;
  background: var(--preview-bg);
  font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;
}

.og-image-wrap {
  aspect-ratio: 1.91 / 1;
  background: var(--preview-fill);
}

.og-image {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.og-image-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--sc-space-2);
  color: var(--preview-muted);
  font-size: var(--sc-fs-sm);
}

.og-image-fallback-icon {
  width: 1.5rem;
  height: 1.5rem;
}

.og-body {
  padding: 0.625rem 0.75rem;
  background: var(--preview-fill);
  border-top: 1px solid var(--preview-border);
}

.og-domain {
  font-size: 0.75rem;
  color: var(--preview-muted);
  margin-bottom: 0.1875rem;
}

.og-title {
  font-size: 1rem;
  font-weight: 600;
  line-height: 1.35;
  color: var(--preview-strong);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.og-description {
  margin-top: 0.1875rem;
  font-size: 0.875rem;
  line-height: 1.4;
  color: var(--preview-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.preview-notes {
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-2);
  font-size: var(--sc-fs-sm);
}

.preview-notes li {
  display: flex;
  align-items: flex-start;
  gap: var(--sc-space-2);
  line-height: 1.45;
}

.note-icon {
  width: 0.875rem;
  height: 0.875rem;
  flex-shrink: 0;
  margin-top: 0.15rem;
}

.note-warn { color: var(--sc-amber); }
.note-info { color: var(--sc-text-3); }

.preview-sd,
.preview-raw {
  margin-top: var(--sc-space-6);
}

.preview-sd-head {
  display: flex;
  align-items: baseline;
  gap: var(--sc-space-3);
  flex-wrap: wrap;
  margin-bottom: var(--sc-space-3);
}

.preview-sd-count {
  font-size: var(--sc-fs-sm);
  color: var(--sc-text-3);
}

.sd-chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sc-space-2);
  margin-bottom: var(--sc-space-3);
}

.sd-chip {
  display: inline-flex;
  align-items: center;
  height: var(--sc-h-badge);
  padding: 0 0.5rem;
  border-radius: var(--sc-radius);
  background: var(--color-brand-50);
  color: var(--color-brand-700);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--sc-fs-xs);
}

.sd-broken,
.sd-caveat {
  display: flex;
  align-items: flex-start;
  gap: var(--sc-space-2);
  font-size: var(--sc-fs-sm);
  line-height: 1.45;
  margin-bottom: var(--sc-space-2);
}

.sd-broken { color: var(--sc-rose); }
.sd-caveat { color: var(--sc-text-3); }

.sd-block {
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius);
  margin-top: var(--sc-space-2);
}

.sd-block-summary {
  display: flex;
  align-items: center;
  gap: var(--sc-space-2);
  flex-wrap: wrap;
  padding: var(--sc-space-2) var(--sc-space-3);
  cursor: pointer;
  font-size: var(--sc-fs-base);
  color: var(--sc-text-2);
}

.sd-block-index {
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--sc-fs-xs);
  color: var(--sc-text-4);
}

.sd-block-error {
  color: var(--sc-rose);
  font-size: var(--sc-fs-xs);
}

.sd-block-code {
  margin: 0;
  padding: var(--sc-space-3);
  border-top: 1px solid var(--sc-border);
  background: var(--sc-surface-2);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--sc-fs-xs);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 20rem;
  overflow-y: auto;
}

.preview-raw-title {
  font-size: var(--sc-fs-sm);
  font-weight: 600;
  color: var(--sc-text-2);
  margin-bottom: var(--sc-space-3);
}

.preview-raw-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--sc-fs-base);
  table-layout: fixed;
}

.preview-raw-table th,
.preview-raw-table td {
  border: 1px solid var(--sc-border);
  padding: var(--sc-space-2) var(--sc-space-3);
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
}

.preview-raw-table th {
  width: 10rem;
  font-weight: 500;
  color: var(--sc-text-2);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--sc-fs-xs);
  background: var(--sc-surface-2);
}

.raw-empty { color: var(--sc-text-4); }

.modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--sc-space-2);
}
</style>

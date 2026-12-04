<template>
  <div class="seo-report">
    <section class="seo-report-section">
      <h2 class="seo-report-heading">整站檢查</h2>
      <table class="seo-table">
        <tbody>
          <tr>
            <td>Sitemap 非空</td>
            <td><StatusIcon :status="report.totalPages > 0 ? 'pass' : 'fail'" /></td>
            <td>共 {{ report.totalPages }} 個網址（來源：{{ report.sitemapUrl }}）</td>
          </tr>
          <tr>
            <td>Robots.txt</td>
            <td><StatusIcon :status="report.robotsOk ? 'pass' : 'fail'" /></td>
            <td>{{ report.robotsOk ? 'OK' : `HTTP ${report.robotsStatus}` }}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="seo-report-section">
      <h2 class="seo-report-heading">規則總覽（fail 頁數 / 總頁數）</h2>
      <table class="seo-table">
        <tbody>
          <tr v-for="rule in ruleList" :key="rule.key">
            <td>{{ rule.label }}</td>
            <td>{{ report.ruleSummary[rule.key] }} / {{ report.totalPages }}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="seo-report-section">
      <div class="seo-report-heading-row">
        <h2 class="seo-report-heading">逐頁結果</h2>
        <span class="seo-report-hint">點擊任一列可查看搜尋結果與社群分享預覽</span>
      </div>
      <div class="seo-table-scroll">
        <table class="seo-table seo-table-matrix">
          <thead>
            <tr>
              <th>URL</th>
              <th v-for="rule in ruleList" :key="rule.key">{{ rule.label }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="page in report.pages"
              :key="page.url"
              class="seo-page-row"
              tabindex="0"
              role="button"
              @click="openPreview(page)"
              @keyup.enter="openPreview(page)"
              @keyup.space.prevent="openPreview(page)"
            >
              <td class="seo-url-cell">
                <Icon name="lucide:eye" class="seo-preview-icon" />
                {{ decodeUrl(page.url) }}
                <span v-if="!page.fetchOk" class="seo-fetch-fail">無法讀取</span>
              </td>
              <td v-for="rule in ruleList" :key="rule.key">
                <StatusIcon :status="page.rules[rule.key]" :reason="page.reasons?.[rule.key]" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <SeoPreviewDialog v-model:open="previewOpen" :page="previewPage" />
  </div>
</template>

<script setup lang="ts">
// 型別集中在 shared/seoCheck.ts，讓這個表格與 <SeoPreviewDialog> 共用同一份定義。
import type { PageCheckResult, PageRuleResults, SeoReport } from '../../shared/seoCheck'
import { decodeUrlForDisplay } from '../utils/urlDisplay'

defineProps<{ report: SeoReport }>()

const previewOpen = ref(false)
const previewPage = ref<PageCheckResult | null>(null)

function openPreview(page: PageCheckResult) {
  previewPage.value = page
  previewOpen.value = true
}

const ruleList: { key: keyof PageRuleResults; label: string }[] = [
  { key: 'h1', label: 'H1 唯一且存在' },
  { key: 'title', label: 'Title 標籤' },
  { key: 'metaDescription', label: 'Meta Description' },
  { key: 'canonical', label: 'Canonical Tag' },
  { key: 'htmlLang', label: 'HTML Lang 屬性' },
  { key: 'openGraph', label: 'Open Graph 標籤' },
  { key: 'favicon', label: 'Favicon' },
  { key: 'analytics', label: 'GA / GTM 追蹤碼' },
]

const decodeUrl = decodeUrlForDisplay
</script>

<style scoped>
.seo-report {
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-6);
}

.seo-report-heading {
  font-size: var(--sc-fs-2xl);
  font-weight: 600;
  margin-bottom: var(--sc-space-3);
}

.seo-report-heading-row {
  display: flex;
  align-items: baseline;
  gap: var(--sc-space-3);
  flex-wrap: wrap;
}

.seo-report-hint {
  font-size: var(--sc-fs-sm);
  color: var(--sc-text-3);
  margin-bottom: var(--sc-space-3);
}

.seo-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--sc-fs-base);
}

.seo-table th,
.seo-table td {
  border: 1px solid var(--sc-border);
  padding: var(--sc-space-2) var(--sc-space-3);
  text-align: left;
}

.seo-table-scroll {
  overflow-x: auto;
}

.seo-table-matrix {
  white-space: nowrap;
}

.seo-page-row {
  cursor: pointer;
}

.seo-page-row:hover,
.seo-page-row:focus-visible {
  background: var(--sc-surface-3);
}

.seo-page-row:focus-visible {
  outline: 2px solid var(--color-brand-500);
  outline-offset: -2px;
}

.seo-url-cell {
  white-space: normal;
  word-break: break-all;
  min-width: 16rem;
}

.seo-preview-icon {
  width: 0.875rem;
  height: 0.875rem;
  margin-right: 0.25rem;
  vertical-align: -0.125rem;
  color: var(--sc-text-4);
}

.seo-page-row:hover .seo-preview-icon {
  color: var(--color-brand-600);
}

.seo-fetch-fail {
  display: inline-block;
  margin-left: 0.5rem;
  padding: 0 0.375rem;
  font-size: var(--sc-fs-xs);
  color: var(--sc-rose);
  background: var(--sc-rose-bg);
  border-radius: var(--sc-radius);
  white-space: nowrap;
}
</style>

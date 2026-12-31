<!-- 一個網站的狀態卡：狀態燈、24 小時長條、回應時間或錯誤、憑證天數。 -->
<template>
  <div class="health-card" :class="`status-${status}`" role="button" tabindex="0" @click="onClick" @keydown.enter.self="emit('open')">
    <div class="card-header">
      <span class="status-dot" :title="STATUS_LABELS[status]" />
      <div class="titles">
        <p class="customer-name">{{ subtitleOf(site) }}</p>
        <p class="project-name" :title="site.name">{{ site.name }}</p>
      </div>
      <UDropdownMenu :items="menu" :ui="{ content: 'z-[60]' }">
        <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-ellipsis" :loading="checking" :aria-label="`${site.name}的選單`" />
      </UDropdownMenu>
    </div>

    <a class="domain" :href="site.url" target="_blank" rel="noopener">
      <span class="host">{{ host }}</span>
      <UIcon name="i-lucide-external-link" class="ext-icon" />
    </a>

    <div class="uptime-bar" :class="{ 'is-refreshed': justRefreshed }" role="img" :aria-label="uptimeSummary(site.history24h)">
      <span v-for="(c, i) in cells" :key="i" class="uptime-cell" :class="[`cell-${c.s}`, { 'is-latest': i === latestCell }]" :title="c.tip" />
    </div>

    <div class="meta-row">
      <span v-if="!site.latest" class="meta muted">尚未檢查</span>
      <template v-else>
        <span v-if="error" class="meta meta-error">{{ error }}</span>
        <span v-else class="meta">{{ site.latest.responseMs }}ms</span>
        <span v-if="tls !== undefined" class="meta" :class="{ 'meta-warn': tls < 30, 'meta-error': tls < 7 }">
          <UIcon v-if="tls < 30" name="i-lucide-triangle-alert" />
          TLS {{ tls }} 天
        </span>
        <span class="meta muted">{{ relativeTime(site.latest.checkedAt, now) }}</span>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import type { MonitorSiteView } from '../../shared/types'
import { STATUS_LABELS, latestError, relativeTime, statusOf, subtitleOf, uptimeCells, uptimeSummary } from '../utils/monitorView'

const props = defineProps<{ site: MonitorSiteView; now: number; checking: boolean; studioCoreUrl: string }>()
const emit = defineEmits<{ open: []; check: [] }>()

const status = computed(() => statusOf(props.site))
const tls = computed(() => props.site.latest?.tlsDaysUntilExpiry)
const error = computed(() => (props.site.latest ? latestError(props.site.latest) : ''))
const host = computed(() => {
  try { return new URL(props.site.url).host }
  catch { return props.site.url }
})
const cells = computed(() => uptimeCells(props.site.history24h, props.now))
const latestCell = computed(() => cells.value.findLastIndex(c => c.s !== 'none'))

function onClick(e: MouseEvent) {
  if (!(e.target as HTMLElement).closest('button, a')) emit('open')
}

const menu = computed<DropdownMenuItem[]>(() => [
  { label: '立即檢查', icon: 'i-lucide-refresh-cw', disabled: props.checking, onSelect: () => emit('check') },
  { label: '開啟網站', icon: 'i-lucide-external-link', to: props.site.url, target: '_blank' },
  ...(props.site.project && props.studioCoreUrl
    ? [{ label: '前往專案', icon: 'i-lucide-arrow-right', to: `${props.studioCoreUrl}/projects/${props.site.project.id}`, target: '_blank' as const }]
    : []),
])

// 資料更新時最新一格閃一下；第一次載入不閃
const justRefreshed = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
watch(() => props.site.latest?.checkedAt, (now, before) => {
  if (!now || !before) return
  justRefreshed.value = true
  clearTimeout(timer)
  timer = setTimeout(() => { justRefreshed.value = false }, 900)
})
onBeforeUnmount(() => clearTimeout(timer))
</script>

<style scoped>
.health-card {
  background: var(--sc-surface);
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius-lg);
  padding: var(--sc-space-4);
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-3);
  transition: box-shadow 120ms ease, transform 120ms ease;
  cursor: pointer;
  outline: none;
}
.health-card:hover {
  box-shadow: var(--sc-shadow-md);
  transform: translateY(-1px);
}
.health-card:focus-visible {
  box-shadow: 0 0 0 3px oklch(0.64 0.18 142 / 0.35);
}
.health-card.status-down { border-color: var(--sc-rose); }

.card-header {
  display: flex;
  align-items: center;
  gap: var(--sc-space-2);
}
.status-dot {
  width: 0.625rem; height: 0.625rem; border-radius: 50%;
  background: var(--sc-text-4);
  flex-shrink: 0;
}
.status-up .status-dot      { background: var(--color-brand-500); box-shadow: 0 0 0 3px oklch(0.64 0.18 142 / 0.15); }
.status-warning .status-dot { background: var(--sc-amber); box-shadow: 0 0 0 3px oklch(0.75 0.14 75 / 0.15); }
.status-down .status-dot    { background: var(--sc-rose); box-shadow: 0 0 0 3px oklch(0.62 0.18 22 / 0.15); }

.titles { flex: 1; min-width: 0; }
.customer-name {
  font-size: var(--sc-fs-xs);
  color: var(--sc-text-3);
  margin: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.project-name {
  font-size: var(--sc-fs-md);
  font-weight: 600;
  color: var(--sc-text);
  margin: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

.domain {
  display: inline-flex; align-items: center; gap: 0.25rem;
  font-family: var(--font-mono), 'JetBrains Mono Variable', ui-monospace, monospace;
  font-size: var(--sc-fs-xs);
  color: var(--sc-text-2);
  text-decoration: none;
  max-width: 100%; min-width: 0;
}
.host { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.domain:hover { color: var(--color-brand-700); }
.ext-icon { width: 0.75rem; height: 0.75rem; opacity: 0.6; flex-shrink: 0; }

.uptime-bar {
  display: flex; gap: 1px;
  height: 1.5rem;
  border-radius: 3px;
  overflow: hidden;
}
.uptime-cell {
  flex: 1;
  min-width: 1px;
  background: var(--sc-surface-3);
  cursor: help;
  transition: opacity 100ms ease;
}
.uptime-cell:hover { opacity: 0.7; }
.uptime-cell.cell-up      { background: var(--color-brand-500); }
.uptime-cell.cell-warning { background: var(--sc-amber); }
.uptime-cell.cell-down    { background: var(--sc-rose); }

/* A：最新一格「呼吸」— 讓卡片看起來是活的 */
@keyframes uptimeCellPulse {
  0%, 100% { opacity: 1; transform: scaleY(1); }
  50%      { opacity: 0.55; transform: scaleY(0.85); }
}
.uptime-cell.is-latest.cell-up,
.uptime-cell.is-latest.cell-warning,
.uptime-cell.is-latest.cell-down,
.uptime-cell.cell-warning,
.uptime-cell.cell-down {
  animation: uptimeCellPulse 1s ease-in-out infinite;
  transform-origin: center;
}

/* D：資料剛更新（latest.checkedAt 變動）→ 最新一格短暫「滑入 + 提亮」— 蓋掉呼吸動畫 900ms */
@keyframes uptimeCellFlashIn {
  0%   { transform: scaleY(0.15); filter: brightness(1.8) saturate(1.3); opacity: 0.6; }
  55%  { transform: scaleY(1);    filter: brightness(1.5) saturate(1.2); opacity: 1;   }
  100% { transform: scaleY(1);    filter: brightness(1) saturate(1);      opacity: 1;   }
}
.uptime-bar.is-refreshed .uptime-cell.is-latest {
  animation: uptimeCellFlashIn 850ms ease-out;
}

/* 尊重使用者「減少動畫」偏好（macOS 系統設定、Windows「顯示動畫」關閉等）*/
@media (prefers-reduced-motion: reduce) {
  .uptime-bar .uptime-cell.uptime-cell.uptime-cell { animation: none;
  }
}

.meta-row {
  display: flex;
  align-items: center;
  gap: var(--sc-space-3);
  flex-wrap: wrap;
}
.meta {
  display: inline-flex; align-items: center; gap: 0.25rem;
  font-size: var(--sc-fs-xs);
  color: var(--sc-text-2);
}
.meta.muted { color: var(--sc-text-4); }
.meta.meta-warn  { color: var(--sc-amber); }
.meta.meta-error { color: var(--sc-rose); font-weight: 500; }
.meta :deep(.iconify) { width: 0.875rem; height: 0.875rem; }
</style>

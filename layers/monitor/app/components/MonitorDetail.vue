<!-- 一個網站的詳情：目前狀態、24 小時事件、最新一次檢查的完整資訊。 -->
<template>
  <div class="detail">
    <div class="detail-header">
      <div class="titles">
        <p class="customer">{{ subtitleOf(site, true) }}</p>
        <h3 class="project">{{ site.name }}</h3>
        <a class="domain" :href="site.url" target="_blank" rel="noopener">{{ site.url }}<UIcon name="i-lucide-external-link" class="ext" /></a>
      </div>
      <UButton variant="soft" color="neutral" icon="i-lucide-refresh-cw" size="sm" label="立即檢查" :loading="checking" :disabled="checking" @click="emit('check')" />
    </div>

    <div class="status-summary" :class="`status-${statusOf(site)}`">
      <span class="dot" />
      <div class="s-text">
        <p class="s-label">目前狀態</p>
        <p class="s-value">{{ STATUS_LABELS[statusOf(site)] }} <span v-if="latest" class="s-when">· {{ relativeTime(latest.checkedAt, now) }}</span></p>
      </div>
    </div>

    <section class="block">
      <div class="block-head">
        <h4>過去 24 小時事件</h4>
        <span class="empty-hint">{{ incidents.length ? `${incidents.length} 筆` : site.history24h.length ? '沒有異常事件' : '還沒有檢查紀錄' }}</span>
      </div>
      <ul v-if="incidents.length" class="incident-list">
        <li v-for="i in incidents" :key="i.startAt" class="incident" :class="`inc-${i.status}`">
          <span class="inc-dot" />
          <div class="inc-body">
            <p class="inc-title"><span class="inc-status">{{ STATUS_LABELS[i.status] }}</span> · {{ i.reason }}</p>
            <p class="inc-time">
              {{ shortTime(i.startAt) }}<template v-if="i.minutes"> · 持續 {{ durationText(i.minutes) }}</template><template v-if="i.count > 1"> · {{ i.count }} 次</template>
            </p>
          </div>
        </li>
      </ul>
    </section>

    <section v-if="latest" class="block">
      <div class="block-head">
        <h4>最新一次檢查詳情</h4>
        <span class="empty-hint">{{ shortTime(latest.checkedAt) }}</span>
      </div>
      <dl class="kv">
        <template v-for="r in rows" :key="r.label">
          <dt>{{ r.label }}</dt>
          <dd :class="{ mono: r.mono, 'v-warn': r.tone === 'warn', 'v-err': r.tone === 'err' }">{{ r.value }}</dd>
        </template>
      </dl>
    </section>
  </div>
</template>

<script setup lang="ts">
import type { MonitorSiteView } from '../../shared/types'
import { STATUS_LABELS, dateText, durationText, errorText, incidentsOf, relativeTime, shortTime, statusOf, subtitleOf } from '../utils/monitorView'

const props = defineProps<{ site: MonitorSiteView; now: number; checking: boolean }>()
const emit = defineEmits<{ check: [] }>()
const latest = computed(() => props.site.latest)
const incidents = computed(() => incidentsOf(props.site.history24h))

interface Row { label: string; value: string; mono?: boolean; tone?: 'warn' | 'err' }
const rows = computed<Row[]>(() => {
  const l = latest.value
  if (!l) return []
  const out: Row[] = []
  if (l.httpStatus) out.push({ label: 'HTTP 狀態', value: String(l.httpStatus), tone: l.httpStatus >= 400 ? 'err' : undefined })
  out.push({ label: '回應時間', value: `${l.responseMs} ms`, tone: l.responseMs > 3000 ? 'warn' : undefined })
  if (l.redirectCount) out.push({ label: '轉址次數', value: `${l.redirectCount} 次`, tone: l.redirectCount >= 3 ? 'warn' : undefined })
  if (l.finalUrl && l.finalUrl !== props.site.url) out.push({ label: '最終網址', value: l.finalUrl, mono: true })
  if (l.server) out.push({ label: 'Server', value: l.server, mono: true })
  if (l.title) out.push({ label: '網頁標題', value: l.title })
  if (l.tlsIssuer) out.push({ label: 'TLS 頒發者', value: l.tlsIssuer })
  if (l.tlsExpiresAt && l.tlsDaysUntilExpiry !== undefined) {
    const d = l.tlsDaysUntilExpiry
    out.push({ label: 'TLS 到期', value: `${dateText(l.tlsExpiresAt)} · 剩 ${d} 天`, tone: d < 7 ? 'err' : d < 30 ? 'warn' : undefined })
  }
  if (l.error) out.push({ label: '錯誤', value: errorText(l.error), tone: 'err' })
  return out
})
</script>

<style scoped>
.detail { display: flex; flex-direction: column; gap: var(--sc-space-6); }

.detail-header { display: flex; align-items: flex-start; gap: var(--sc-space-3); }
.titles { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.25rem; }
.customer { font-size: var(--sc-fs-xs); color: var(--sc-text-3); margin: 0; }
.project {
  font-size: var(--sc-fs-2xl); font-weight: 600; color: var(--sc-text); margin: 0;
  letter-spacing: -0.015em;
}
.domain {
  font-family: var(--font-mono), 'JetBrains Mono Variable', ui-monospace, monospace;
  font-size: var(--sc-fs-sm); color: var(--sc-text-2); text-decoration: none;
  display: inline-flex; align-items: center; gap: 0.25rem;
  overflow-wrap: anywhere;
}
.domain:hover { color: var(--color-brand-700); }
.ext { width: 0.75rem; height: 0.75rem; opacity: 0.6; }

.status-summary {
  display: flex; align-items: center; gap: var(--sc-space-3);
  padding: var(--sc-space-3) var(--sc-space-4);
  background: var(--sc-surface-2);
  border-radius: var(--sc-radius);
  border: 1px solid var(--sc-border);
}
.status-summary .dot { width: 0.75rem; height: 0.75rem; border-radius: 50%; background: var(--sc-text-4); }
.status-up .dot { background: var(--color-brand-500); box-shadow: 0 0 0 4px oklch(0.64 0.18 142 / 0.15); }
.status-warning .dot { background: var(--sc-amber); box-shadow: 0 0 0 4px oklch(0.75 0.14 75 / 0.15); }
.status-down .dot { background: var(--sc-rose); box-shadow: 0 0 0 4px oklch(0.62 0.18 22 / 0.15); }
.s-text { flex: 1; }
.s-label { font-size: var(--sc-fs-xs); color: var(--sc-text-3); margin: 0; }
.s-value { font-size: var(--sc-fs-md); color: var(--sc-text); margin: 0; font-weight: 500; }
.s-when { color: var(--sc-text-3); font-weight: normal; }

.block { display: flex; flex-direction: column; gap: var(--sc-space-3); }
.block-head { display: flex; justify-content: space-between; align-items: baseline; }
.block-head h4 { font-size: var(--sc-fs-md); font-weight: 600; color: var(--sc-text); margin: 0; }
.empty-hint { font-size: var(--sc-fs-xs); color: var(--sc-text-3); }

.incident-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: var(--sc-space-2); }
.incident {
  display: flex; gap: var(--sc-space-3);
  padding: var(--sc-space-3) var(--sc-space-4);
  border: 1px solid var(--sc-border);
  border-radius: var(--sc-radius);
  background: var(--sc-surface);
}
.inc-dot { width: 0.5rem; height: 0.5rem; border-radius: 50%; margin-top: 0.375rem; flex-shrink: 0; }
.inc-warning .inc-dot { background: var(--sc-amber); }
.inc-down .inc-dot { background: var(--sc-rose); }
.inc-body { flex: 1; min-width: 0; }
.inc-title { font-size: var(--sc-fs-sm); color: var(--sc-text); margin: 0 0 0.125rem 0; }
.inc-status { font-weight: 600; }
.inc-warning .inc-status { color: var(--sc-amber); }
.inc-down .inc-status { color: var(--sc-rose); }
.inc-time { font-size: var(--sc-fs-xs); color: var(--sc-text-3); margin: 0; }

.kv {
  display: grid;
  grid-template-columns: 6.5rem 1fr;
  gap: var(--sc-space-2) var(--sc-space-4);
  margin: 0;
}
.kv dt { font-size: var(--sc-fs-xs); color: var(--sc-text-3); }
.kv dd {
  font-size: var(--sc-fs-sm); color: var(--sc-text); margin: 0;
  overflow-wrap: anywhere;
}
.kv dd.mono { font-family: var(--font-mono), 'JetBrains Mono Variable', ui-monospace, monospace; font-size: var(--sc-fs-xs); }
.kv dd.v-warn { color: var(--sc-amber); font-weight: 500; }
.kv dd.v-err { color: var(--sc-rose); font-weight: 500; }
</style>

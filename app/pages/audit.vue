<!-- 操作紀錄：唯讀列表，只能篩選與翻頁。時間以台北時區顯示。 -->
<template>
  <div class="mx-auto max-w-6xl space-y-4">
    <h1 class="text-xl font-bold text-(--ui-text-highlighted)">操作紀錄</h1>

    <form class="flex flex-wrap items-end gap-3" @submit.prevent="search">
      <UFormField label="模組"><UInput v-model="form.module" placeholder="例如 ai" /></UFormField>
      <UFormField label="對象"><UInput v-model="form.target" placeholder="例如站台代號" /></UFormField>
      <UFormField label="操作者"><UInput v-model="form.actor" placeholder="操作者帳號代號" /></UFormField>
      <UButton type="submit" icon="i-lucide-search" label="查詢" />
    </form>

    <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="error" />

    <div class="overflow-x-auto rounded-lg border border-(--es-border) bg-(--ui-bg)">
      <table class="w-full text-sm">
        <thead class="bg-(--ui-bg-muted) text-left text-(--ui-text-muted)">
          <tr>
            <th class="px-3 py-2 font-medium">時間（台北）</th>
            <th class="px-3 py-2 font-medium">操作者</th>
            <th class="px-3 py-2 font-medium">模組</th>
            <th class="px-3 py-2 font-medium">操作</th>
            <th class="px-3 py-2 font-medium">對象</th>
            <th class="px-3 py-2 font-medium">結果</th>
            <th class="px-3 py-2 font-medium">變更</th>
            <th class="px-3 py-2 font-medium">來源 IP</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="it in data?.items ?? []" :key="it.id" class="border-t border-(--es-border) align-top">
            <td class="whitespace-nowrap px-3 py-2">{{ formatTaipei(it.at) }}</td>
            <td class="px-3 py-2">{{ it.actor.name }}</td>
            <td class="px-3 py-2">{{ it.module }}</td>
            <td class="whitespace-nowrap px-3 py-2">{{ actionLabel(it.action) }}</td>
            <td class="px-3 py-2">{{ it.target }}</td>
            <td class="px-3 py-2">
              <UBadge v-if="it.result === 'ok'" color="success" variant="subtle" label="成功" />
              <UBadge v-else color="error" variant="subtle" :label="it.errorCode ? `失敗（${it.errorCode}）` : '失敗'" />
            </td>
            <td class="px-3 py-2">
              <div v-for="(pair, field) in it.changes ?? {}" :key="field" class="whitespace-nowrap">
                {{ field }}：{{ show(pair[0]) }} → {{ show(pair[1]) }}
              </div>
            </td>
            <td class="px-3 py-2">{{ it.ip }}</td>
          </tr>
          <tr v-if="!pending && !(data?.items.length)">
            <td colspan="8" class="px-3 py-8 text-center text-(--ui-text-muted)">沒有符合的紀錄</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="data" class="flex items-center justify-between text-sm text-(--ui-text-muted)">
      <span>共 {{ data.total }} 筆</span>
      <UPagination v-if="data.total > PAGE_SIZE" :page="page" :total="data.total" :items-per-page="PAGE_SIZE" @update:page="(p: number) => (page = p)" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { actionLabel, formatTaipei } from '~/utils/auditLabels'

interface Item {
  id: string
  at: string
  actor: { sub: string; name: string }
  module: string
  action: string
  target: string
  changes?: Record<string, [unknown, unknown]>
  result: 'ok' | 'error'
  errorCode?: string
  ip: string
}

const PAGE_SIZE = 50
const form = reactive({ module: '', target: '', actor: '' })
const applied = reactive({ module: '', target: '', actor: '' })
const page = ref(1)

const { data, pending, error: fetchError } = await useFetch<{ items: Item[]; total: number; page: number }>('/api/audit', {
  query: computed(() => ({ ...applied, page: page.value })),
  watch: [page, applied],
})
const error = computed(() => (fetchError.value ? '讀取操作紀錄失敗，請稍後再試。' : ''))

function search() {
  Object.assign(applied, { module: form.module.trim(), target: form.target.trim(), actor: form.actor.trim() })
  page.value = 1
}

const show = (v: unknown): string => (v === '' || v === null || v === undefined ? '（空）' : typeof v === 'object' ? JSON.stringify(v) : String(v))

useHead({ title: '操作紀錄 - ES Console' })
</script>

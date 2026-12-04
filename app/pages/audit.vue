<!-- 操作紀錄：唯讀列表，只能篩選與翻頁。時間以台北時區顯示。 -->
<template>
  <div class="sc-page">
    <div class="sc-page-head">
      <div class="sc-page-head-left">
        <h1 class="sc-page-title">操作紀錄</h1>
        <span v-if="data" class="sc-soft">共 {{ data.total }} 筆</span>
      </div>
    </div>

    <form class="flex flex-wrap items-end gap-3" @submit.prevent="search">
      <UFormField label="模組"><UInput v-model="form.module" placeholder="例如 ai" /></UFormField>
      <UFormField label="對象"><UInput v-model="form.target" placeholder="例如站台代號" /></UFormField>
      <UFormField label="操作者"><UInput v-model="form.actor" placeholder="操作者帳號代號" /></UFormField>
      <UButton type="submit" icon="i-lucide-search" label="查詢" />
    </form>

    <UAlert v-if="error" color="error" variant="subtle" icon="i-lucide-circle-alert" :title="error" />

    <div class="sc-table-wrap">
      <table class="sc-table">
        <thead>
          <tr>
            <th>時間（台北）</th>
            <th>操作者</th>
            <th>模組</th>
            <th>操作</th>
            <th>對象</th>
            <th>結果</th>
            <th>變更</th>
            <th>來源 IP</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="it in data?.items ?? []" :key="it.id" class="align-top">
            <td class="sc-nowrap sc-num">{{ formatTaipei(it.at) }}</td>
            <td><span class="sc-name-main">{{ it.actor.name }}</span></td>
            <td><span class="sc-badge sc-badge-neutral">{{ it.module }}</span></td>
            <td class="sc-nowrap">{{ actionLabel(it.action) }}</td>
            <td><span class="sc-code">{{ it.target }}</span></td>
            <td>
              <span v-if="it.result === 'ok'" class="sc-badge sc-badge-brand">成功</span>
              <span v-else class="sc-badge sc-badge-rose">{{ it.errorCode ? `失敗（${it.errorCode}）` : '失敗' }}</span>
            </td>
            <td class="sc-soft">
              <div v-for="(pair, field) in it.changes ?? {}" :key="field" class="sc-nowrap">
                {{ field }}：{{ show(pair[0]) }} → {{ show(pair[1]) }}
              </div>
            </td>
            <td class="sc-soft sc-num">{{ it.ip }}</td>
          </tr>
          <tr v-if="!pending && !(data?.items.length)">
            <td colspan="8" class="py-8 text-center sc-soft">沒有符合的紀錄</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="data && data.total > PAGE_SIZE" class="flex justify-end">
      <UPagination :page="page" :total="data.total" :items-per-page="PAGE_SIZE" @update:page="(p: number) => (page = p)" />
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

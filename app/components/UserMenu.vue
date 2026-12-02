<!-- 上方列的使用者選單：顯示登入者名字，並提供登出。 -->
<template>
  <UDropdownMenu :items="items" :content="{ align: 'end', sideOffset: 6 }" :ui="{ content: 'min-w-56' }">
    <button type="button" class="ml-1 flex h-9 items-center gap-2 border-l border-(--es-border) pl-3 pr-1" aria-label="使用者選單">
      <UAvatar :text="name.slice(0, 1)" size="sm" />
      <span class="hidden max-w-36 truncate text-sm font-medium text-(--ui-text-muted) sm:inline">{{ name }}</span>
      <UIcon name="i-lucide-chevron-down" class="size-3.5 text-(--ui-text-muted)" />
    </button>
  </UDropdownMenu>
</template>

<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'

const { data: me } = useFetch<{ sub: string; name: string }>('/api/me', { server: false, key: 'me' })
const name = computed(() => me.value?.name || '使用者')

async function logout() {
  try {
    await $fetch('/auth/logout', { method: 'POST' })
  } finally {
    // 整頁導向，避免留下登入時的頁面狀態。
    window.location.href = '/login-error?code=logout'
  }
}

const items = computed<DropdownMenuItem[][]>(() => [
  [{ type: 'label', label: name.value }],
  [{ label: '登出', icon: 'i-lucide-log-out', onSelect: logout }],
])
</script>

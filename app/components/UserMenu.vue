<!-- 上方列的使用者選單。Task 2 加上 /api/me 之後，改讀登入者的名字與 Email。 -->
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

// 暫時的預設名稱，Task 2 換成 /api/me。
const name = ref('使用者')

const items = computed<DropdownMenuItem[][]>(() => [
  [{ type: 'label', label: name.value }],
  // 登出在 Task 2 接上 /api/auth/logout。
  [{ label: '登出', icon: 'i-lucide-log-out', disabled: true }],
])
</script>

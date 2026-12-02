<!-- 外框：上方列（品牌、使用者選單）＋左側選單＋內容區。風格參考 es-tasks。 -->
<template>
  <div class="min-h-screen bg-(--ui-bg-muted)">
    <header class="fixed inset-x-0 top-0 z-40 flex h-(--es-topbar-h) items-center border-b border-(--es-border) bg-(--ui-bg) pr-4">
      <UButton
        class="ml-2 md:hidden"
        color="neutral"
        variant="ghost"
        :icon="sidebarOpen ? 'i-lucide-x' : 'i-lucide-menu'"
        aria-label="切換選單"
        @click="toggleSidebar"
      />
      <NuxtLink to="/" class="flex h-full items-center gap-2 px-5 text-(--ui-text-highlighted) no-underline md:w-(--es-sidebar-w)" aria-label="ES Console 首頁">
        <UIcon name="i-lucide-layout-dashboard" class="size-5 text-primary" />
        <span class="hidden text-lg font-bold tracking-tight md:inline">ES Console</span>
      </NuxtLink>
      <div class="flex-1" />
      <UColorModeButton />
      <UserMenu />
    </header>

    <AppSidebar :open="sidebarOpen" />
    <div v-if="sidebarOpen" class="fixed inset-0 top-(--es-topbar-h) z-20 bg-black/30 md:hidden" @click="sidebarOpen = false" />

    <main class="min-h-screen pt-(--es-topbar-h) md:pl-(--es-sidebar-w)">
      <div class="p-6">
        <slot />
      </div>
    </main>
  </div>
</template>

<script setup lang="ts">
const sidebarOpen = ref(false)
function toggleSidebar() { sidebarOpen.value = !sidebarOpen.value }
const route = useRoute()
watch(() => route.fullPath, () => { sidebarOpen.value = false })
</script>

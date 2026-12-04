<!-- 外框：照 studio-core 的 layouts/default.vue（上方列＋可收合側欄＋內容區），顏色、尺寸都走 --sc-* token。 -->
<template>
  <div class="app-shell">
    <header class="topbar">
      <button class="icon-btn menu-toggle" :title="sidebarOpen ? '關閉選單' : '選單'" aria-label="切換選單" @click="sidebarOpen = !sidebarOpen">
        <UIcon :name="sidebarOpen ? 'i-lucide-x' : 'i-lucide-menu'" />
      </button>

      <NuxtLink to="/" class="brand" aria-label="ES Console 首頁">
        <span class="brand-name">ES CONSOLE</span>
      </NuxtLink>

      <div class="topbar-middle" />

      <div class="topbar-right">
        <ClientOnly>
          <button class="icon-btn" :title="isDark ? '切換到淺色模式' : '切換到深色模式'" :aria-label="isDark ? '切換到淺色模式' : '切換到深色模式'" @click="toggleColorMode">
            <UIcon :name="isDark ? 'i-lucide-sun' : 'i-lucide-moon'" />
          </button>
          <div class="topbar-user">
            <span class="topbar-avatar"><UIcon name="i-lucide-user" /></span>
            <span class="topbar-user-name">{{ name }}</span>
            <button class="icon-btn" title="登出" aria-label="登出" @click="logout">
              <UIcon name="i-lucide-log-out" />
            </button>
          </div>
        </ClientOnly>
      </div>
    </header>

    <ClientOnly>
      <AppSidebar :open="sidebarOpen" />
      <template #fallback>
        <aside class="sidebar-fallback" aria-hidden="true" />
      </template>
    </ClientOnly>

    <div v-if="sidebarOpen" class="sidebar-backdrop" @click="sidebarOpen = false" />

    <div class="app-main">
      <main class="page-content">
        <slot />
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
const colorMode = useColorMode()
const isDark = computed(() => colorMode.value === 'dark')
function toggleColorMode() { colorMode.preference = isDark.value ? 'light' : 'dark' }

const { data: me } = useFetch<{ sub: string; name: string }>('/api/me', { server: false, key: 'me' })
const name = computed(() => me.value?.name || '')

async function logout() {
  try {
    await $fetch('/auth/logout', { method: 'POST' })
  } finally {
    // 整頁導向，避免留下登入時的頁面狀態。
    window.location.href = '/login-error?code=logout'
  }
}

const sidebarOpen = ref(false)
const route = useRoute()
watch(() => route.fullPath, () => { sidebarOpen.value = false })
</script>

<style scoped>
.app-shell { min-height: 100vh; background: var(--sc-canvas); }
.app-main {
  margin-left: var(--sc-sidebar-w);
  padding-top: var(--sc-h-topbar);
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  transition: margin-left 160ms ease;
}
.topbar {
  position: fixed; top: 0; left: 0; right: 0; z-index: 40;
  height: var(--sc-h-topbar);
  display: flex; align-items: center;
  padding: 0 var(--sc-space-8) 0 0;
  background: var(--sc-surface);
  border-bottom: 1px solid var(--sc-border);
  backdrop-filter: saturate(180%) blur(8px);
}
.icon-btn.menu-toggle { display: none; margin-left: var(--sc-space-3); }
.brand {
  height: 100%;
  padding: 0 var(--sc-space-6);
  display: flex; align-items: center;
  color: var(--sc-text);
  text-decoration: none;
  flex-shrink: 0;
}
.brand-name { white-space: nowrap; font-size: 1.5rem; line-height: 2rem; font-weight: 700; }
.topbar-middle { flex: 1; min-width: 0; }
.topbar-right { display: flex; align-items: center; gap: var(--sc-space-2); }
.topbar-user {
  display: inline-flex; align-items: center; gap: var(--sc-space-3);
  padding: 0 var(--sc-space-2) 0 var(--sc-space-4);
  margin-left: var(--sc-space-1);
  border-left: 1px solid var(--sc-border);
  height: var(--sc-h-btn);
}
.topbar-avatar {
  width: calc(1.625rem * var(--sc-scale)); height: calc(1.625rem * var(--sc-scale));
  border-radius: 50%;
  background: var(--sc-surface-3); color: var(--sc-text-2);
  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.topbar-avatar :deep(svg), .topbar-avatar :deep(span) { width: calc(0.8125rem * var(--sc-scale)); height: calc(0.8125rem * var(--sc-scale)); }
.topbar-user-name {
  font-size: var(--sc-fs-sm); font-weight: 500; color: var(--sc-text);
  max-width: 8.75rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.icon-btn {
  width: var(--sc-h-btn); height: var(--sc-h-btn);
  display: inline-flex; align-items: center; justify-content: center;
  background: transparent; border: none; border-radius: var(--sc-radius);
  color: var(--sc-text-2); cursor: pointer;
  transition: background 120ms, color 120ms;
}
.icon-btn:hover { background: var(--sc-surface-3); color: var(--sc-text); }
.icon-btn :deep(svg), .icon-btn :deep(span) { width: calc(1rem * var(--sc-scale)); height: calc(1rem * var(--sc-scale)); }
.page-content { padding: var(--sc-space-8); flex: 1; }
.sidebar-fallback {
  position: fixed; top: var(--sc-h-topbar); left: 0;
  width: var(--sc-sidebar-w); height: calc(100vh - var(--sc-h-topbar));
  background: var(--sc-surface-2); border-right: 1px solid var(--sc-border);
}
.sidebar-backdrop {
  position: fixed; inset: var(--sc-h-topbar) 0 0 0; z-index: 25;
  background: rgb(0 0 0 / 0.4); backdrop-filter: blur(2px);
}
@media (max-width: 768px) {
  .icon-btn.menu-toggle { display: inline-flex; }
  .app-main { margin-left: 0; }
  .sidebar-fallback { display: none; }
  .brand { padding: 0 var(--sc-space-4) 0 var(--sc-space-2); }
  .brand-name { font-size: 1.125rem; }
  .topbar { padding-right: var(--sc-space-4); }
  .topbar-user-name { display: none; }
}
@media (min-width: 769px) { .sidebar-backdrop { display: none; } }
</style>

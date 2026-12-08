<!-- 側欄：樣式照 studio-core 的 AppSidebar（可收合、只剩圖示時 hover 顯示名稱）；
     項目讀 appConfig.consoleModules（各 layer 自己加），經 navGroups 排序。 -->
<template>
  <aside class="app-sidebar" :class="{ 'is-open': open, 'is-collapsed': collapsed }" data-testid="app-sidebar">
    <nav class="nav" aria-label="主選單">
      <div v-for="group in groups" :key="group.id" class="nav-section">
        <div class="nav-label">{{ group.label }}</div>
        <NuxtLink
          v-for="item in group.items"
          :key="item.to"
          :to="item.to"
          class="nav-item"
          :class="{ 'is-active': isActive(item.to) }"
          :data-tip="collapsed ? item.label : undefined"
          :aria-label="collapsed ? item.label : undefined"
        >
          <UIcon :name="item.icon || group.icon" class="nav-icon" />
          <span class="nav-item-label">{{ item.label }}</span>
        </NuxtLink>
      </div>
    </nav>

    <button type="button" class="collapse-toggle" :title="collapsed ? '展開選單' : '收合選單'" @click="toggle">
      <UIcon :name="collapsed ? 'i-lucide-chevron-right' : 'i-lucide-chevron-left'" class="collapse-icon" />
      <span class="collapse-toggle-label">收合選單</span>
    </button>
  </aside>
</template>

<script setup lang="ts">
defineProps<{ open?: boolean }>()

const route = useRoute()
const appConfig = useAppConfig()
// 各 layer 可以設旗標（例如臘腸狗管理員），控制帶 flag 的側欄項目要不要顯示
const navFlags = useState<Record<string, boolean>>('consoleNavFlags', () => ({}))
const groups = computed(() => visibleNavGroups(appConfig.consoleModules as ConsoleModule[], navFlags.value))
const { collapsed, toggle } = useSidebarCollapsed()

function isActive(to: string): boolean {
  return route.path === to || route.path.startsWith(`${to}/`)
}
</script>

<style scoped>
.app-sidebar {
  position: fixed;
  top: var(--sc-h-topbar);
  bottom: 0;
  left: 0;
  width: var(--sc-sidebar-w);
  background: var(--sc-surface-2);
  border-right: 1px solid var(--sc-border);
  display: flex;
  flex-direction: column;
  z-index: 30;
  transition: width 160ms ease;
}

/* Nav */
.nav {
  flex: 1;
  overflow-y: auto;
  padding: var(--sc-space-4) var(--sc-space-3);
  display: flex;
  flex-direction: column;
  gap: var(--sc-space-6);
}
.nav-section { display: flex; flex-direction: column; gap: 0.125rem; }
.nav-label {
  font-size: var(--sc-fs-2xs);
  font-weight: 600;
  color: var(--sc-text-3);
  text-transform: uppercase;
  letter-spacing: 0.08em;
  padding: var(--sc-space-1) var(--sc-space-3) var(--sc-space-2);
}
.nav-item {
  display: flex;
  align-items: center;
  gap: var(--sc-space-4);
  height: var(--sc-h-nav);
  padding: 0 var(--sc-space-3);
  border-radius: var(--sc-radius);
  font-size: var(--sc-fs-base);
  color: var(--sc-text-2);
  text-decoration: none;
  transition: background 120ms, color 120ms;
}
.nav-item:hover { background: var(--sc-surface-3); color: var(--sc-text); }
.nav-icon {
  width: calc(0.9375rem * var(--sc-scale));
  height: calc(0.9375rem * var(--sc-scale));
  color: var(--sc-text-3);
  flex-shrink: 0;
}
.nav-item:hover .nav-icon { color: var(--sc-text-2); }
.nav-item.is-active {
  background: var(--color-brand-50);
  color: var(--color-brand-700);
  font-weight: 500;
}
.nav-item.is-active .nav-icon { color: var(--color-brand-600); }

/* 收合切換按鈕（底部）*/
.collapse-toggle {
  display: flex;
  align-items: center;
  gap: var(--sc-space-3);
  margin: var(--sc-space-2) var(--sc-space-3) var(--sc-space-3);
  padding: 0 var(--sc-space-3);
  height: var(--sc-h-nav);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--sc-radius);
  color: var(--sc-text-3);
  font-size: var(--sc-fs-xs);
  cursor: pointer;
  text-align: left;
  transition: background 120ms, color 120ms;
}
.collapse-toggle:hover { background: var(--sc-surface-3); color: var(--sc-text); }
.collapse-toggle .collapse-icon {
  width: calc(0.9375rem * var(--sc-scale));
  height: calc(0.9375rem * var(--sc-scale));
  flex-shrink: 0;
}

/* ── 收合模式：只剩 icon（桌機版）── */
.app-sidebar.is-collapsed .nav {
  padding-left: 0;
  padding-right: 0;
  overflow: visible;              /* 讓 tooltip 可以浮出 sidebar 邊界，不被裁掉 */
}
.app-sidebar.is-collapsed { overflow: visible; }
.app-sidebar.is-collapsed .nav-label { display: none; }
.app-sidebar.is-collapsed .nav-item {
  justify-content: center;
  padding: 0;
  margin: 0 auto;
  width: calc(var(--sc-h-nav) + var(--sc-space-2));
}
.app-sidebar.is-collapsed .nav-item-label { display: none; }

/* 收合時 hover 選單 icon，右側浮出該項目文字（快、無延遲，跟原生 title 差異大）*/
.app-sidebar.is-collapsed .nav-item { position: relative; }
.app-sidebar.is-collapsed .nav-item[data-tip]:hover::after,
.app-sidebar.is-collapsed .nav-item[data-tip]:focus-visible::after {
  content: attr(data-tip);
  position: absolute;
  left: calc(100% + 0.5rem);
  top: 50%;
  transform: translateY(-50%);
  z-index: 40;
  padding: 0.25rem 0.5rem;
  background: var(--sc-text);
  color: var(--sc-surface);
  font-size: var(--sc-fs-xs);
  font-weight: 500;
  border-radius: var(--sc-radius);
  white-space: nowrap;
  pointer-events: none;
  box-shadow: var(--sc-shadow-md);
}
.app-sidebar.is-collapsed .collapse-toggle {
  justify-content: center;
  padding: 0;
  margin: var(--sc-space-2) auto var(--sc-space-3);
  width: calc(var(--sc-h-nav) + var(--sc-space-2));
}
.app-sidebar.is-collapsed .collapse-toggle-label { display: none; }
/* 手機版永遠是展開狀態（開/關由 drawer 控制），忽略 is-collapsed */
@media (max-width: 768px) {
  .app-sidebar.is-collapsed { width: var(--sc-sidebar-w-expanded); }
  .app-sidebar.is-collapsed .nav-item { justify-content: flex-start; padding: 0 var(--sc-space-3); margin: 0; width: auto; }
  .app-sidebar.is-collapsed .nav-item-label,
  .app-sidebar.is-collapsed .nav-label,
  .app-sidebar.is-collapsed .collapse-toggle-label { display: initial; }
  .app-sidebar.is-collapsed .collapse-toggle { justify-content: flex-start; padding: 0 var(--sc-space-3); margin: var(--sc-space-2) var(--sc-space-3) var(--sc-space-3); width: auto; }
}

/* Responsive: 手機版收合 sidebar，由漢堡按鈕切換 is-open */
@media (max-width: 768px) {
  .app-sidebar {
    transform: translateX(-100%);
    transition: transform 180ms ease;
    box-shadow: var(--sc-shadow-lg);
  }
  .app-sidebar.is-open { transform: translateX(0); }
}
</style>

<!-- 側欄：讀 appConfig.consoleModules（各 layer 自己加），經 navGroups 排序。 -->
<template>
  <aside
    class="fixed bottom-0 left-0 top-(--es-topbar-h) z-30 w-(--es-sidebar-w) overflow-y-auto border-r border-(--es-border) bg-(--ui-bg) p-3 transition-transform max-md:shadow-lg"
    :class="open ? 'translate-x-0' : 'max-md:-translate-x-full'"
    data-testid="app-sidebar"
  >
    <nav aria-label="主選單" class="flex flex-col gap-6">
      <section v-for="group in groups" :key="group.id" class="flex flex-col gap-0.5">
        <div class="flex items-center gap-1.5 px-3 pb-1 pt-1 text-xs font-semibold tracking-wider text-(--ui-text-muted)">
          <UIcon :name="group.icon" class="size-3.5" />
          {{ group.label }}
        </div>
        <NuxtLink
          v-for="item in group.items"
          :key="item.to"
          :to="item.to"
          class="flex h-9 items-center gap-3 rounded-md px-3 text-sm text-(--ui-text-muted) no-underline transition-colors hover:bg-(--ui-bg-elevated) hover:text-(--ui-text)"
          :class="{ '!bg-primary/10 font-medium !text-primary': isActive(item.to) }"
        >
          <UIcon v-if="item.icon" :name="item.icon" class="size-4 shrink-0" />
          <span class="truncate">{{ item.label }}</span>
        </NuxtLink>
      </section>
    </nav>
  </aside>
</template>

<script setup lang="ts">
defineProps<{ open?: boolean }>()

const route = useRoute()
const appConfig = useAppConfig()
const groups = computed(() => navGroups(appConfig.consoleModules as ConsoleModule[]))

function isActive(to: string): boolean {
  return route.path === to || route.path.startsWith(`${to}/`)
}
</script>

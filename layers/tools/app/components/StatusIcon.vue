<template>
  <span
    class="status-icon-trigger"
    :class="{ 'has-tooltip': status !== 'pass' && !!reason }"
    :data-tooltip="status !== 'pass' ? reason : undefined"
  >
    <Icon :name="icon" class="status-icon" :class="`status-icon-${status}`" />
  </span>
</template>

<script setup lang="ts">
const props = defineProps<{ status: 'pass' | 'warn' | 'fail'; reason?: string }>()

const icon = computed(() => {
  if (props.status === 'pass') return 'lucide:check-circle-2'
  if (props.status === 'warn') return 'lucide:alert-triangle'
  return 'lucide:x-circle'
})
</script>

<style scoped>
.status-icon-trigger {
  display: inline-flex;
  position: relative;
}

.status-icon {
  width: 1.125rem;
  height: 1.125rem;
}

.status-icon-pass { color: var(--color-brand-600); }
.status-icon-warn { color: var(--sc-amber); }
.status-icon-fail { color: var(--sc-rose); }

.has-tooltip {
  cursor: help;
}

.has-tooltip::after {
  content: attr(data-tooltip);
  position: absolute;
  bottom: calc(100% + 0.375rem);
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: 16rem;
  padding: 0.375rem 0.625rem;
  font-size: var(--sc-fs-xs);
  line-height: 1.4;
  text-align: left;
  color: var(--sc-text);
  background: var(--sc-surface);
  border: 1px solid var(--sc-border-2);
  border-radius: var(--sc-radius);
  box-shadow: var(--sc-shadow-md);
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 0.12s ease;
  z-index: 20;
}

.has-tooltip:hover::after,
.has-tooltip:focus-visible::after {
  opacity: 1;
  visibility: visible;
}
</style>

<!-- 全域確認視窗，由 useConfirm() 控制，在 app.vue 掛一次。 -->
<template>
  <UModal
    :open="state.open"
    :title="state.title || '確認'"
    :ui="{ overlay: 'z-[100]', content: 'z-[100] max-w-[24rem]' }"
    @update:open="(v: boolean) => { if (!v) handle(false) }"
  >
    <template #body>
      <p class="whitespace-pre-line text-sm text-(--ui-text-muted)">
        {{ state.message }}
      </p>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton variant="ghost" color="neutral" @click="handle(false)">
          {{ state.cancelText || '取消' }}
        </UButton>
        <UButton :color="state.color || 'primary'" @click="handle(true)">
          {{ state.confirmText || '確認' }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
const { state, handle } = useConfirm()
</script>

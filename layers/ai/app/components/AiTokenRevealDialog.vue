<!-- 顯示新授權碼一次。授權碼只存在這個元件的 token 變數；關閉就清掉。不寫 log、不進網址、不用 toast。 -->
<template>
  <UModal :open="open" title="新的授權碼" :dismissible="false" @update:open="(v: boolean) => { if (!v) close() }">
    <template #body>
      <p class="mb-3 text-sm text-(--ui-text-muted)">請現在複製並交給客戶站。關閉後就再也看不到。</p>
      <input
        ref="field"
        :value="token"
        readonly
        class="w-full rounded-md border border-(--sc-border) bg-(--sc-surface-2) px-3 py-2 font-mono text-sm"
        @focus="($event.target as HTMLInputElement).select()"
      >
      <p v-if="copied" class="mt-2 text-sm text-(--ui-success)">已複製</p>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton icon="i-lucide-copy" variant="outline" color="neutral" label="複製" @click="copy" />
        <UButton label="我已複製，關閉" @click="close" />
      </div>
    </template>
  </UModal>
</template>

<script setup lang="ts">
const props = defineProps<{ modelValue: string | null }>()
const emit = defineEmits<{ 'update:modelValue': [v: string | null] }>()

const token = computed(() => props.modelValue ?? '')
const open = computed(() => !!props.modelValue)
const copied = ref(false)
const field = ref<HTMLInputElement | null>(null)

async function copy() {
  try {
    await navigator.clipboard.writeText(token.value)
    copied.value = true
  }
  catch {
    // 沒有剪貼簿權限：選取文字讓使用者自己按 Ctrl/Cmd+C
    field.value?.focus()
    field.value?.select()
  }
}

function close() {
  copied.value = false
  emit('update:modelValue', null)
}
</script>

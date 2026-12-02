<!-- 登入失敗／已登出的說明頁（公開，不需要登入）。 -->
<template>
  <div class="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
    <UIcon :name="code === 'logout' ? 'i-lucide-circle-check' : 'i-lucide-circle-alert'" class="size-10 text-primary" />
    <h1 class="text-xl font-bold">{{ code === 'logout' ? '已登出' : '無法登入' }}</h1>
    <p class="text-(--ui-text-muted)">{{ message }}</p>
    <UButton v-if="code !== 'denied'" label="使用 StudioCore 登入" icon="i-lucide-log-in" external to="/auth/sso/start" />
  </div>
</template>

<script setup lang="ts">
const MESSAGES: Record<string, string> = {
  denied: '你的 StudioCore 帳號沒有使用 ES Console 的權限。',
  state: '登入流程逾時或已失效，請重新登入。',
  provider: 'StudioCore 登入失敗，請稍後再試；持續發生請聯絡管理員。',
  config: 'ES Console 的單一登入設定不完整，請聯絡管理員。',
  logout: '你已經登出。',
}

const route = useRoute()
const code = computed(() => (typeof route.query.code === 'string' ? route.query.code : ''))
const message = computed(() => MESSAGES[code.value] ?? MESSAGES.provider!)

useHead({ title: '登入 - ES Console' })
</script>

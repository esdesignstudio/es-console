<!-- 登入失敗／已登出的說明頁（公開，不需要登入）。 -->
<template>
  <div class="login-shell">
    <div class="login-card">
      <div class="login-brand">ES CONSOLE</div>
      <UIcon :name="code === 'logout' ? 'i-lucide-circle-check' : 'i-lucide-circle-alert'" class="login-icon" :class="code === 'logout' ? 'is-ok' : 'is-err'" />
      <h1 class="login-title">{{ code === 'logout' ? '已登出' : '無法登入' }}</h1>
      <p class="sc-soft">{{ message }}</p>
      <UButton v-if="code !== 'denied'" block label="使用 StudioCore 登入" icon="i-lucide-log-in" external to="/auth/sso/start" />
    </div>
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

<style scoped>
.login-shell { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: var(--sc-space-7); background: var(--sc-canvas); }
.login-card {
  width: 100%; max-width: 24rem;
  display: flex; flex-direction: column; align-items: center; gap: var(--sc-space-5); text-align: center;
  padding: var(--sc-space-10) var(--sc-space-9);
  background: var(--sc-surface); border: 1px solid var(--sc-border); border-radius: var(--sc-radius-lg); box-shadow: var(--sc-shadow-md);
}
.login-brand { font-size: 1.5rem; font-weight: 700; color: var(--sc-text); }
.login-icon { width: 2.25rem; height: 2.25rem; }
.login-icon.is-ok { color: var(--color-brand-600); }
.login-icon.is-err { color: var(--sc-rose); }
.login-title { font-size: var(--sc-fs-2xl); font-weight: 600; color: var(--sc-text); margin: 0; }
</style>

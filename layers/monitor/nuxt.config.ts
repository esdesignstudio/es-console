// 網站監測模組（2026-12-31 從 studio-core 搬來）：每小時檢查客戶與自家網站，狀態改變時通知 Discord。
export default defineNuxtConfig({
  runtimeConfig: {
    monitorDiscordWebhook: '', // NUXT_MONITOR_DISCORD_WEBHOOK；空值 = 只檢查、不通知
  },
  nitro: {
    experimental: { tasks: true },
    // 每小時第 5 分鐘檢查一次
    scheduledTasks: { '5 * * * *': ['monitor:check-sites'] },
  },
})

export default defineNuxtConfig({
  compatibilityDate: '2025-05-15',
  ssr: false,
  devtools: { enabled: false },
  extends: ['./layers/ai'],
  modules: ['@nuxt/ui'],
  css: ['~/assets/css/main.css'],
  colorMode: { preference: 'system', fallback: 'light', classSuffix: '' },
  app: {
    head: {
      title: 'ES Console',
      htmlAttrs: { lang: 'zh-TW' },
      meta: [{ name: 'robots', content: 'noindex, nofollow' }],
    },
  },
  // 圖示只用本機 Lucide，不連 Iconify API
  icon: {
    provider: 'none',
    fallbackToApi: false,
    serverBundle: false,
    clientBundle: {
      // app.config.ts 裡的圖示名稱（各 layer 的 consoleModules）也要掃到
      scan: {
        globInclude: ['app/**/*.{vue,ts}', 'layers/**/*.{vue,ts}'],
        globExclude: ['node_modules', '.nuxt', '.output'],
      },
      // Nuxt UI 元件內部用到、掃不到的圖示
      icons: [
        'lucide:loader-circle', 'lucide:chevron-down', 'lucide:chevron-up', 'lucide:chevron-left', 'lucide:chevron-right',
        'lucide:check', 'lucide:x', 'lucide:minus', 'lucide:plus', 'lucide:search', 'lucide:circle-check', 'lucide:circle-x',
        'lucide:circle-alert', 'lucide:info', 'lucide:ellipsis', 'lucide:arrow-left', 'lucide:arrow-right',
        'lucide:sun', 'lucide:moon', 'lucide:monitor',
      ],
    },
  },
  // 機密只放伺服器端（預設空字串，由 NUXT_* 環境變數帶入）。鍵會在 Task 2、4 補上。
  runtimeConfig: {},
})

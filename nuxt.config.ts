export default defineNuxtConfig({
  compatibilityDate: '2025-05-15',
  ssr: false,
  devtools: { enabled: false },
  extends: ['./layers/ai', './layers/tools', './layers/dcsn', './layers/monitor'],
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
        'lucide:circle-alert', 'lucide:info', 'lucide:ellipsis', 'lucide:arrow-left', 'lucide:arrow-right', 'lucide:arrow-up-right',
        'lucide:sun', 'lucide:moon', 'lucide:monitor',
      ],
    },
  },
  // 機密只放伺服器端（預設空字串，由 NUXT_* 環境變數帶入）。Task 4 會再補 es-ai 與資料庫的鍵。
  runtimeConfig: {
    sessionSecret: '', // NUXT_SESSION_SECRET，至少 32 字元
    ssoIssuer: '', // NUXT_SSO_ISSUER，例如 https://studiocore.sauce-stack.co
    ssoClientId: 'es-console',
    ssoClientSecret: '', // NUXT_SSO_CLIENT_SECRET
    publicOrigin: '', // NUXT_PUBLIC_ORIGIN，例如 https://console.e-s.tw；沒設就用請求自己的 origin
    cookieSecure: process.env.NODE_ENV !== 'development', // 預設只有 `nuxt dev` 不加 Secure；本機跑正式 build 走 http 時設 NUXT_COOKIE_SECURE=false
    aiAdminToken: '', // NUXT_AI_ADMIN_TOKEN，es-ai 管理 API 的 Bearer 金鑰
    aiAdminUrls: 'http://es-ai-1:9091,http://es-ai-2:9091', // NUXT_AI_ADMIN_URLS，逗號分隔；連線失敗才換下一個
    mongodbUri: '', // NUXT_MONGODB_URI，例如 mongodb://127.0.0.1:27017/es_console
    // 開發用假登入：DEV_FAKE_LOGIN=1 且 `nuxt dev` 才成立；正式 build 的路由另外用 import.meta.dev 擋掉。
    devFakeLogin: process.env.DEV_FAKE_LOGIN === '1',
  },
})

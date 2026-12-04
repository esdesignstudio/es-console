// 工具模組（從 studio-core 搬來的內部工具：SEO 檢查、網頁轉 Figma）。頁面、API、工具都放在這個 layer 裡。
export default defineNuxtConfig({
  runtimeConfig: {
    // 網頁轉 Figma 總開關（NUXT_FIGMA_CAPTURE_ENABLED / NUXT_PUBLIC_FIGMA_CAPTURE_ENABLED）。
    // ss-uat 的 sidecar 出口封鎖驗證通過前保持 false（見 CLAUDE.md「網頁轉 Figma」）。
    figmaCaptureEnabled: 'false',
    figmaCaptureBrowserWs: '', // NUXT_FIGMA_CAPTURE_BROWSER_WS，例如 ws://browser:3000?token=…；正式環境沒設會失敗
    figmaCaptureRetentionDays: '90', // NUXT_FIGMA_CAPTURE_RETENTION_DAYS
    figmaPluginSecret: '', // NUXT_FIGMA_PLUGIN_SECRET，外掛 token 簽章金鑰（至少 32 字元）
    public: {
      figmaCaptureEnabled: 'false',
    },
  },
  nitro: {
    experimental: { tasks: true },
    // 容器 TZ=Asia/Taipei：每天 03:30 清掉超過保留天數的擷取與孤兒資料夾
    scheduledTasks: { '30 3 * * *': ['cleanup:figma-captures'] },
  },
})

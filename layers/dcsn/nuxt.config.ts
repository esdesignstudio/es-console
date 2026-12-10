// 臘腸狗（dcsn CMS）遠端 MCP 模組：站台管理、OAuth、MCP 端點與管理頁都放在這個 layer 裡。
export default defineNuxtConfig({
  runtimeConfig: {
    dcsnMcpEnabled: 'false', // NUXT_DCSN_MCP_ENABLED，總開關；compose 用 DCSN_MCP_ENABLED 帶入
    dcsnSecretKey: '', // NUXT_DCSN_SECRET_KEY，專用帳號密碼的加密金鑰（至少 32 字元）
    dcsnRetentionDays: '90', // NUXT_DCSN_RETENTION_DAYS，快照與備份保留天數
    dcsnAdminSubs: '', // NUXT_DCSN_ADMIN_SUBS，臘腸狗管理員的 StudioCore 使用者 id（SSO sub），逗號分隔；空 = 沒有管理員
  },
  nitro: {
    experimental: { tasks: true },
    // 容器 TZ=Asia/Taipei：每天 04:15 清掉超過保留天數的快照、備份與過期上傳檔
    scheduledTasks: { '15 4 * * *': ['cleanup:dcsn'] },
  },
})

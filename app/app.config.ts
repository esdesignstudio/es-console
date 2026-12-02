import type { ConsoleModule } from './utils/nav'

// 核心自己的「系統」群組；各 layer 在自己的 app.config.ts 加 consoleModules，Nuxt 會把陣列合併。
export default defineAppConfig({
  ui: { colors: { primary: 'green', neutral: 'slate' } },
  consoleModules: [
    { id: 'system', label: '系統', icon: 'i-lucide-settings', order: 1000, items: [{ label: '操作紀錄', to: '/audit', icon: 'i-lucide-scroll-text' }] },
  ] satisfies ConsoleModule[],
})

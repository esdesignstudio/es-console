export default defineAppConfig({
  consoleModules: [
    { id: 'ai', label: 'AI 服務', icon: 'i-lucide-sparkles', order: 10, items: [{ label: '站台', to: '/ai/sites', icon: 'i-lucide-server' }] },
  ],
})

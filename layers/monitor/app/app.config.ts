export default defineAppConfig({
  consoleModules: [
    {
      id: 'monitor', label: '網站監測', icon: 'i-lucide-activity', order: 25,
      items: [
        { label: '狀態', to: '/monitor', icon: 'i-lucide-layout-grid' },
        { label: '監控項目', to: '/monitor/sites', icon: 'i-lucide-list-checks' },
      ],
    },
  ],
})

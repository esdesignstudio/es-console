export default defineAppConfig({
  consoleModules: [
    {
      id: 'dcsn', label: '臘腸狗 MCP', icon: 'i-lucide-dog', order: 30,
      items: [
        { label: '使用說明', to: '/dcsn/guide', icon: 'i-lucide-book-open' },
        { label: '站台', to: '/dcsn/sites', icon: 'i-lucide-globe' },
        { label: '上傳區', to: '/dcsn/uploads', icon: 'i-lucide-image-up' },
        { label: '備份與還原', to: '/dcsn/backups', icon: 'i-lucide-archive-restore' },
        { label: '連線', to: '/dcsn/connections', icon: 'i-lucide-plug' },
      ],
    },
  ],
})

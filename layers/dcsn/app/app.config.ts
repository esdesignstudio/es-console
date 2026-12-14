export default defineAppConfig({
  consoleModules: [
    {
      id: 'dcsn', label: '臘腸狗', icon: 'i-lucide-dog', order: 30,
      items: [
        { label: '使用說明', to: '/dcsn/guide' },
        { label: '站台', to: '/dcsn/sites' },
        { label: '上傳區', to: '/dcsn/uploads' },
        { label: '備份與還原', to: '/dcsn/backups' },
        { label: '連線', to: '/dcsn/connections' },
      ],
    },
  ],
})

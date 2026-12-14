export default defineAppConfig({
  consoleModules: [
    { id: 'tools', label: '工具', icon: 'i-lucide-wrench', order: 20, items: [{ label: 'SEO 檢查', to: '/tools/seo-check', icon: 'i-lucide-search-check' }, { label: '網頁轉 Figma', to: '/tools/html-to-figma', icon: 'i-lucide-figma' }] },
  ],
})

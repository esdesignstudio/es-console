// 每天清理臘腸狗的過期快照、備份與上傳區檔案。實際清理在 Task 10 補上，目前只是佔位。
export default defineTask({
  meta: { name: 'cleanup:dcsn', description: '清理臘腸狗過期的快照、備份與上傳檔' },
  run() {
    return { result: 'noop' }
  },
})

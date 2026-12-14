// 自己是不是臘腸狗管理員（只拿 true/false，名單只在伺服器端）。
// 同時設定側欄旗標 consoleNavFlags.dcsnAdmin，讓「連線」頁的「所有人」分頁只對管理員顯示。真正的權限由 API 檢查（非管理員 403）。
export function useDcsnAdmin() {
  const isAdmin = useState<boolean | null>('dcsnIsAdmin', () => null)
  const flags = useState<Record<string, boolean>>('consoleNavFlags', () => ({}))
  async function refresh(): Promise<boolean> {
    try {
      const r = await $fetch<{ isAdmin: boolean }>('/api/dcsn/admin/me')
      isAdmin.value = r.isAdmin === true
    }
    catch {
      isAdmin.value = false // 沒登入或錯誤：一律當成不是管理員，不跳錯誤提示
    }
    flags.value = { ...flags.value, dcsnAdmin: isAdmin.value }
    return isAdmin.value
  }
  return { isAdmin, refresh }
}

// 共用的 API 錯誤處理：401 導去登入；其他錯誤用 toast 顯示伺服器的中文訊息。
export function useApiErrorHandler() {
  const toast = useToast()
  return function handle(e: any) {
    if (e?.statusCode === 401 || e?.status === 401 || e?.response?.status === 401) {
      window.location.href = '/auth/sso/start?return=' + encodeURIComponent(window.location.pathname + window.location.search)
    }
    else {
      const msg = e?.data?.message || e?.data?.statusMessage || '操作失敗，請稍後再試。'
      toast.add({ title: '操作失敗', description: String(msg), color: 'error' })
    }
  }
}

// 包 $fetch：錯誤交給上面處理後再丟出去，讓呼叫端收尾。
export function useApi() {
  const handle = useApiErrorHandler()
  return async function api<T>(url: string, opts: Record<string, any> = {}): Promise<T> {
    try {
      return await $fetch<T>(url, opts as any) as T
    }
    catch (e: any) {
      handle(e)
      throw e
    }
  }
}

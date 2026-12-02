// 全域確認系統，取代 window.confirm。
//   const ok = await confirm({ title: '確定刪除？', message: '此動作無法復原' })
// 狀態存在 useState，由 <AppConfirmDialog>（掛在 app.vue）渲染；回傳 true 表示按確認，false 表示取消或關閉。

export interface ConfirmOptions {
  title?: string
  message?: string
  confirmText?: string
  cancelText?: string
  /** 危險操作傳 'error' */
  color?: 'primary' | 'error' | 'warning' | 'neutral'
}

interface ConfirmState extends ConfirmOptions {
  open: boolean
  resolve?: (ok: boolean) => void
}

export function useConfirm() {
  const state = useState<ConfirmState>('app:confirm', () => ({ open: false }))

  function confirm(opts: ConfirmOptions = {}): Promise<boolean> {
    return new Promise((resolve) => {
      // 同時只能有一個；新的進來，舊的視為取消
      if (state.value.open && state.value.resolve) state.value.resolve(false)
      state.value = { ...opts, open: true, resolve }
    })
  }

  function handle(ok: boolean) {
    const r = state.value.resolve
    state.value = { ...state.value, open: false, resolve: undefined }
    r?.(ok)
  }

  return { state: readonly(state), confirm, handle }
}

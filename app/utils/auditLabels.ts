export const ACTION_LABELS: Record<string, string> = {
  'site.create': '新增站台',
  'site.update': '修改站台',
  'site.suspend': '停用站台',
  'site.resume': '恢復站台',
  'site.setKey': '設定 Anthropic 金鑰',
  'site.rotateToken': '換發授權碼',
  'usage.export': '匯出用量',
  'seo.deleteHistory': '刪除 SEO 檢查紀錄',
  'figma.deleteCapture': '刪除網頁轉 Figma 擷取',
  'figma.revokeToken': '撤銷 Figma 外掛連線',
}

export const actionLabel = (a: string): string => ACTION_LABELS[a] ?? a

/** 以台北時區顯示，例如 2026-12-02 18:30:05 */
export function formatTaipei(iso: string | Date): string {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(new Date(iso))
  return parts
}

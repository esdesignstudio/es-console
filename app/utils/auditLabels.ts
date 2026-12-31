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
  'monitor.site.create': '新增監控項目',
  'monitor.site.update': '修改監控項目',
  'monitor.site.delete': '刪除監控項目',
  'dcsn.site.create': '新增臘腸狗站台',
  'dcsn.site.update': '修改臘腸狗站台',
  'dcsn.site.open': '打開臘腸狗站台',
  'dcsn.site.close': '關閉臘腸狗站台',
  'dcsn.site.write_blocked': '擋下寫入（正式站沒打開）',
  'dcsn.content.write': '臘腸狗寫入內容',
  'dcsn.content.create': '臘腸狗新增內容',
  'dcsn.content.publish': '臘腸狗發佈內容',
  'dcsn.content.restore': '臘腸狗還原內容',
  'dcsn.media.upload': '臘腸狗上傳媒體',
  'dcsn.media.drop': '臘腸狗放入上傳區',
  'dcsn.category.create': '臘腸狗新增分類',
  'dcsn.schema.propose': '臘腸狗提出欄位變更',
  'dcsn.schema.approve': '臘腸狗核准欄位變更',
  'dcsn.schema.reject': '臘腸狗駁回欄位變更',
  'dcsn.schema.execute': '臘腸狗執行欄位變更',
  'dcsn.schema.restore': '臘腸狗還原欄位',
  'dcsn.oauth.connect': '臘腸狗 MCP 連線授權',
  'dcsn.oauth.revoke': '臘腸狗 MCP 撤銷連線',
  'dcsn.oauth.admin_revoke': '臘腸狗 MCP 管理員撤銷他人連線',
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

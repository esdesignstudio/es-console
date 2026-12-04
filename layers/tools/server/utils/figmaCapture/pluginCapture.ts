// 外掛 API 回傳的擷取摘要（captures 列表與 by-code 共用同一組欄位）
export function toPluginCapture(c: any) {
  return {
    id: String(c._id),
    url: c.url,
    createdAt: c.createdAt,
    importCode: c.importCode,
    viewports: c.viewports,
  }
}

// 下載檔名：取 Content-Disposition 的 filename（支援 filename*=UTF-8''...）；沒有就用 fallback。
export function filenameFromDisposition(header: string | null | undefined, fallback = 'es-ai-usage.csv'): string {
  if (!header) return fallback
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header)
  if (star?.[1]) {
    try {
      const n = decodeURIComponent(star[1].trim())
      if (n) return n
    }
    catch { /* 往下試 */ }
  }
  const plain = /filename\s*=\s*(?:"([^"]*)"|([^;]+))/i.exec(header)
  const name = (plain?.[1] ?? plain?.[2] ?? '').trim()
  return name || fallback
}

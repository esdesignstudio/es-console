import { expect, it } from 'vitest'
import { filenameFromDisposition } from '../layers/ai/app/utils/download'

it('解析 Content-Disposition 檔名', () => {
  expect(filenameFromDisposition('attachment; filename="es-ai-usage-202612-202612.csv"')).toBe('es-ai-usage-202612-202612.csv')
  expect(filenameFromDisposition('attachment; filename=a.csv')).toBe('a.csv')
  expect(filenameFromDisposition("attachment; filename*=UTF-8''%E7%94%A8%E9%87%8F.csv")).toBe('用量.csv')
  expect(filenameFromDisposition(null)).toBe('es-ai-usage.csv')
  expect(filenameFromDisposition('attachment')).toBe('es-ai-usage.csv')
  expect(filenameFromDisposition('attachment; filename=""', 'x.csv')).toBe('x.csv')
})

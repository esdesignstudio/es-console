import { describe, it, expect } from 'vitest'
import { generateCode } from '~~/layers/tools/server/utils/figmaCapture/codes'

const CHARSET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

describe('generateCode', () => {
  it('長度正確且只含字集字元', () => {
    const c = generateCode(8)
    expect(c).toHaveLength(8)
    for (const ch of c) expect(CHARSET).toContain(ch)
  })
  it('1000 次無重複', () => {
    const s = new Set<string>()
    for (let i = 0; i < 1000; i++) s.add(generateCode(8))
    expect(s.size).toBe(1000)
  })
})

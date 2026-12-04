import { randomInt } from 'node:crypto'

// 去掉易混淆字元（I / L / O / 0 / 1）
const CHARSET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export function generateCode(length: number): string {
  let out = ''
  for (let i = 0; i < length; i++) out += CHARSET[randomInt(CHARSET.length)]
  return out
}

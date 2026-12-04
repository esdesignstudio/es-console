import { createHash } from 'node:crypto'
import type { RawNode } from '~~/layers/tools/shared/figma-capture/types'
import { isMeaningfulClass } from '../naming'

const hash12 = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 12)

/** grid-template-columns 的軌道數（括號內的空白不算分隔；repeat(N, …) 展開成 N 倍）。 */
function gridColumns(v: string | undefined): number {
  if (!v || v === 'none') return 0
  const rep = /^repeat\(\s*(\d+)\s*,\s*(.+)\)$/.exec(v.trim())
  if (rep) return Number(rep[1]) * gridColumns(rep[2])
  let depth = 0
  let count = 0
  let inTrack = false
  for (const ch of v) {
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (depth === 0 && /\s/.test(ch)) inTrack = false
    else if (!inTrack) { inTrack = true; count++ }
  }
  return count
}

function build(n: RawNode, withLayout: boolean): string {
  const cls = n.classList.filter(isMeaningfulClass).sort().join('.')
  let self = `${n.tag}|${cls}`
  if (withLayout) {
    const s = n.style
    self += `|${s['display'] ?? ''}|${s['flex-direction'] ?? ''}|${s['position'] ?? ''}|${gridColumns(s['grid-template-columns'])}`
  }
  return `${self}(${n.children.map(c => build(c, withLayout)).join(',')})`
}

/** 版面骨架：tag + 有意義 class + display / flex-direction / position / grid 欄數，遞迴含子節點。文字、圖片、顏色、尺寸不算。 */
export function layoutSignature(n: RawNode): string {
  return hash12(build(n, true))
}

/** 配對用骨架：只有 tag + class，遞迴含子節點。 */
export function pairingSignature(n: RawNode): string {
  return hash12(build(n, false))
}

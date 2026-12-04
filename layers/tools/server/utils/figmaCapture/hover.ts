import type { Page } from 'puppeteer-core'
import type { RawNode } from '~~/layers/tools/shared/figma-capture/types'

/** hover 只收不會改版面的視覺欄位（不收 transform 等） */
export const HOVER_KEYS = ['background-color', 'background-image', 'color', 'border-top-color', 'border-right-color',
  'border-bottom-color', 'border-left-color', 'box-shadow', 'opacity', 'text-decoration-line'] as const

const HOVER_TAGS = new Set(['a', 'button', 'summary', 'label'])

function walk(n: RawNode, out: RawNode[] = []): RawNode[] {
  out.push(n)
  for (const c of n.children) walk(c, out)
  return out
}

/** 在頁內讀一批 path 的 HOVER_KEYS（找不到的 path 略過） */
function readStylesInPage(args: { paths: string[]; keys: string[] }): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const p of args.paths) {
    let el: Element | null = null
    try { el = document.querySelector(p) } catch { el = null }
    if (!el) continue
    const cs = getComputedStyle(el)
    const s: Record<string, string> = {}
    for (const k of args.keys) s[k] = cs.getPropertyValue(k)
    out[p] = s
  }
  return out
}

/**
 * 對可能有 hover 效果的元素（a / button / summary / label / cursor:pointer）
 * 用 CDP 強制 :hover，量「自己＋子孫」的樣式差異，直接寫進 RawNode.hover。
 * 擷取前 freezeAnimationsInPage 已把 transition 設為 none，強制後可立刻讀到最終值。
 * 任何錯誤都吞掉，保留已量到的。
 */
export async function measureHover(
  page: Page,
  root: RawNode,
  opts: { maxElements?: number; budgetMs?: number } = {},
): Promise<{ measured: number; timedOut: boolean }> {
  const maxElements = opts.maxElements ?? 150
  const budgetMs = opts.budgetMs ?? 20000
  const deadline = Date.now() + budgetMs
  let measured = 0
  let timedOut = false

  // cursor 會繼承：cursor:pointer 的元素量過就已涵蓋子孫，其子孫不再當候選（否則會灌爆上限）。
  // 沒被 pointer 祖先涵蓋的 a/button/summary/label 仍各自成為候選。
  const picked: RawNode[] = []
  const collect = (n: RawNode, covered: boolean) => {
    if (n.tag.startsWith('::')) return
    let childCovered = covered
    if (!covered) {
      const pointer = n.style.cursor === 'pointer'
      if (pointer || HOVER_TAGS.has(n.tag)) picked.push(n)
      if (pointer) childCovered = true
    }
    for (const c of n.children) collect(c, childCovered)
  }
  collect(root, false)
  const candidates = picked
    .sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height)
    .slice(0, maxElements)

  type Cdp = Awaited<ReturnType<Page['createCDPSession']>>
  const session: { cdp: Cdp | null } = { cdp: null }
  let aborted = false
  const work = async () => {
    try {
      const cdp = (session.cdp = await page.createCDPSession())
      await cdp.send('DOM.enable')
      await cdp.send('CSS.enable')
      const doc = await cdp.send('DOM.getDocument', { depth: 0 })
      for (const n of candidates) {
        if (aborted) break
        if (Date.now() >= deadline) { timedOut = true; break }
        try {
          const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: n.path })
          if (!nodeId) continue
          const paths = walk(n).filter(d => !d.tag.startsWith('::')).map(d => d.path)
          const keys = [...HOVER_KEYS]
          const before = await page.evaluate(readStylesInPage, { paths, keys })
          await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] })
          let after: Record<string, Record<string, string>>
          try {
            after = await page.evaluate(readStylesInPage, { paths, keys })
          } finally {
            await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] }).catch(() => {})
          }
          const hover: Record<string, Record<string, string>> = {}
          for (const p of paths) {
            const b = before[p]
            const a = after[p]
            if (!b || !a) continue
            const diff: Record<string, string> = {}
            for (const k of keys) if (a[k] !== b[k]) diff[k] = a[k]!
            if (Object.keys(diff).length) hover[p] = diff
          }
          // 已逾時放棄就不再寫入：measureHover 早已返回，呼叫端可能正在用 root
          if (aborted) break
          if (Object.keys(hover).length) n.hover = hover
          measured++
        } catch {
          // 單一元素量測失敗就略過
        }
      }
    } catch {
      // CDP 失敗不影響擷取
    }
  }
  // 整體以計時器強制收尾：卡住的 evaluate / CDP 呼叫也不會拖過 budgetMs
  let timer: ReturnType<typeof setTimeout> | undefined
  const stalled = new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), Math.max(0, budgetMs)) })
  try {
    const r = await Promise.race([work().then(() => 'done' as const), stalled])
    if (r === 'timeout') { timedOut = true; aborted = true }
  } finally {
    clearTimeout(timer)
    session.cdp?.detach().catch(() => {})
  }
  return { measured, timedOut }
}

import type { DrawFrame, DrawNode, DrawText, DrawTextRun, DrawTextStyle, DrawTypographyToken, ViewportKey } from '~~/layers/tools/shared/figma-capture/types'

type Combo = Pick<DrawTextRun, 'fontSize' | 'lineHeightPx' | 'letterSpacingPx' | 'weight' | 'italic' | 'textCase'> & { family: string; families: string[] }
interface Group {
  rep: Combo                           // 代表值：群內次數最多的原始組合
  count: number                        // 字元數
  runs: DrawTextRun[]
  tags: Map<string, number>            // 標籤 → 字元數（只收標題 / 按鈕 / 連結）
  sample: { text: string; count: number }
}
interface Style { desktop?: Group; mobile?: Group }

const MAX_STYLES = 12
const SIZE_TOLERANCE = 1
const LINE_HEIGHT_TOLERANCE = 2
const LETTER_SPACING_TOLERANCE = 0.5
const SAMPLE_LENGTH = 20
const TOLERANCE_LIMIT = 100
const HEADING_RE = /^h[1-6]$/
const BODY_NAMES = ['Body/Large', 'Body/Regular', 'Body/Small', 'Caption']

interface TextUse { node: DrawText; tag: string | undefined }

/** 走訪 frame 樹收集文字節點（含實例覆寫的 run）；標題 / 按鈕 / 連結的標籤會往下傳給裡面的 span */
function collect(roots: DrawFrame[]): TextUse[] {
  const out: TextUse[] = []
  const walk = (n: DrawNode, inherited: string | undefined) => {
    const own = n.tag && (HEADING_RE.test(n.tag) || n.tag === 'button' || n.tag === 'a') ? n.tag : undefined
    const tag = own ?? inherited
    if (n.kind === 'frame') n.children.forEach(c => walk(c, tag))
    else if (n.kind === 'text') out.push({ node: n, tag })
    else if (n.kind === 'instance') {
      // 實例覆寫的文字 run 不在任何 frame 樹裡：每個覆寫當成一個虛擬文字節點，標籤沿用實例的
      for (const o of Object.values(n.overrides)) {
        if (o.runs?.length) out.push({ node: { kind: 'text', characters: o.characters ?? '', runs: o.runs } as DrawText, tag })
      }
    }
  }
  roots.forEach(r => walk(r, undefined))
  return out
}

const comboKey = (c: Combo) => [c.family, c.weight, c.italic ? 1 : 0, c.fontSize, c.lineHeightPx ?? 'n', c.letterSpacingPx, c.textCase].join('|')
const sampleOf = (n: DrawText, r: DrawTextRun) => Array.from(n.characters.slice(r.start, r.end).replace(/\s+/g, ' ').trim()).slice(0, SAMPLE_LENGTH).join('')

function groupRuns(uses: TextUse[]): { groups: Group[]; of: Map<DrawText, Group> } {
  const byKey = new Map<string, Group>()
  const nodeRuns = new Map<DrawText, Map<DrawTextRun, number>>()
  for (const { node, tag } of uses) {
    for (const run of node.runs) {
      const len = run.end - run.start
      if (len <= 0) continue
      const combo: Combo = { family: run.families[0] ?? '', families: run.families, weight: run.weight, italic: run.italic, fontSize: run.fontSize, lineHeightPx: run.lineHeightPx, letterSpacingPx: run.letterSpacingPx, textCase: run.textCase }
      const key = comboKey(combo)
      let g = byKey.get(key)
      if (!g) {
        g = { rep: combo, count: 0, runs: [], tags: new Map(), sample: { text: '', count: 0 } }
        byKey.set(key, g)
      }
      g.count += len
      g.runs.push(run)
      if (tag) g.tags.set(tag, (g.tags.get(tag) ?? 0) + len)
      if (len > g.sample.count) g.sample = { text: sampleOf(node, run), count: len }
      if (!nodeRuns.has(node)) nodeRuns.set(node, new Map())
      nodeRuns.get(node)!.set(run, len)
    }
  }
  const groups = [...byKey.values()]
  // 每個文字節點的代表群：覆蓋最多字元的 run 所屬的群
  const groupOfRun = new Map<DrawTextRun, Group>()
  for (const g of groups) for (const r of g.runs) groupOfRun.set(r, g)
  const of = new Map<DrawText, Group>()
  for (const [node, runs] of nodeRuns) {
    let best: DrawTextRun | null = null
    let bestLen = -1
    for (const [run, len] of runs) if (len > bestLen) { best = run; bestLen = len }
    if (best) of.set(node, groupOfRun.get(best)!)
  }
  return { groups, of }
}

function mergeable(a: Combo, b: Combo, tol: number): boolean {
  if (a.family !== b.family || a.weight !== b.weight || a.italic !== b.italic || a.textCase !== b.textCase) return false
  if (Math.abs(a.fontSize - b.fontSize) > tol) return false
  if (Math.abs(a.letterSpacingPx - b.letterSpacingPx) > LETTER_SPACING_TOLERANCE) return false
  const lhTol = LINE_HEIGHT_TOLERANCE + tol - SIZE_TOLERANCE
  if (a.lineHeightPx === null || b.lineHeightPx === null) return tol > SIZE_TOLERANCE || a.lineHeightPx === b.lineHeightPx
  return Math.abs(a.lineHeightPx - b.lineHeightPx) <= lhTol
}

/** 把 g 併進 into；into 的代表值不變，標籤與範例文字合併 */
function absorb(into: Group, g: Group) {
  into.count += g.count
  into.runs.push(...g.runs)
  for (const [t, n] of g.tags) into.tags.set(t, (into.tags.get(t) ?? 0) + n)
  if (g.sample.count > into.sample.count) into.sample = g.sample
}

/** 先用基本容差合併；群數超過上限就把字級容差每次 +1px 再合併，直到 ≤ 上限 */
function mergeGroups(raw: Group[]): Group[] {
  const sorted = [...raw].sort((a, b) => b.count - a.count)
  let result = sorted
  for (let tol = SIZE_TOLERANCE; tol <= TOLERANCE_LIMIT; tol++) {
    const kept: Group[] = []
    for (const g of sorted) {
      const target = kept.find(k => mergeable(k.rep, g.rep, tol))
      if (target) absorb(target, cloneGroup(g)); else kept.push(cloneGroup(g))
    }
    result = kept
    if (kept.length <= MAX_STYLES) return kept
  }
  // 字重 / 字型不同的群容差再大也併不起來：最後把最小的群併進字級最接近的
  while (result.length > MAX_STYLES) {
    result.sort((a, b) => b.count - a.count)
    const small = result.pop()!
    let near = result[0]!
    for (const k of result) if (Math.abs(k.rep.fontSize - small.rep.fontSize) < Math.abs(near.rep.fontSize - small.rep.fontSize)) near = k
    absorb(near, small)
  }
  return result
}

/** 每輪放寬都從原始群重來，不能改到上一輪的結果 */
function cloneGroup(g: Group): Group {
  return { ...g, runs: [...g.runs], tags: new Map(g.tags), sample: { ...g.sample } }
}

const contentOf = (n: DrawText) => n.characters.replace(/\s+/g, '')

/** 文字內容相同（≥ 2 字）的桌機群與手機群互相投票，依票數貪婪配對；剩下的依字級由大到小一一對應 */
function pairGroups(d: { groups: Group[]; of: Map<DrawText, Group> }, m: { groups: Group[]; of: Map<DrawText, Group> }, du: TextUse[], mu: TextUse[], mergedOf: (g: Group, side: 'd' | 'm') => Group): Style[] {
  const byContent = (uses: TextUse[], of: Map<DrawText, Group>, side: 'd' | 'm') => {
    const map = new Map<string, Group[]>()
    for (const u of uses) {
      const c = contentOf(u.node)
      const g = of.get(u.node)
      if (Array.from(c).length < 2 || !g) continue
      const list = map.get(c) ?? []
      list.push(mergedOf(g, side))
      map.set(c, list)
    }
    return map
  }
  const dc = byContent(du, d.of, 'd')
  const mc = byContent(mu, m.of, 'm')
  const votes = new Map<Group, Map<Group, number>>()
  for (const [c, dl] of dc) {
    const ml = mc.get(c)
    if (!ml) continue
    for (const a of dl) for (const b of ml) {
      const row = votes.get(a) ?? new Map<Group, number>()
      row.set(b, (row.get(b) ?? 0) + 1)
      votes.set(a, row)
    }
  }
  const flat: { a: Group; b: Group; n: number }[] = []
  for (const [a, row] of votes) for (const [b, n] of row) flat.push({ a, b, n })
  flat.sort((x, y) => y.n - x.n || (y.a.count + y.b.count) - (x.a.count + x.b.count))
  const styles: Style[] = []
  const usedD = new Set<Group>()
  const usedM = new Set<Group>()
  for (const v of flat) {
    if (usedD.has(v.a) || usedM.has(v.b)) continue
    usedD.add(v.a); usedM.add(v.b)
    styles.push({ desktop: v.a, mobile: v.b })
  }
  const restD = d.groups.filter(g => !usedD.has(g)).sort((a, b) => b.rep.fontSize - a.rep.fontSize)
  const restM = m.groups.filter(g => !usedM.has(g)).sort((a, b) => b.rep.fontSize - a.rep.fontSize)
  for (let i = 0; i < Math.max(restD.length, restM.length); i++) styles.push({ desktop: restD[i], mobile: restM[i] })
  return styles
}

const nameSize = (s: Style) => (s.desktop ?? s.mobile)!.rep.fontSize
const tagChars = (s: Style, pred: (t: string) => boolean) => {
  const per = new Map<string, number>()
  let sum = 0
  for (const g of [s.desktop, s.mobile]) if (g) for (const [t, n] of g.tags) if (pred(t)) { per.set(t, (per.get(t) ?? 0) + n); sum += n }
  return { per, sum }
}
const totalChars = (s: Style) => (s.desktop?.count ?? 0) + (s.mobile?.count ?? 0)

/** 依桌機字級（沒有桌機用手機）由大到小依序命名；名稱不重複 */
function nameStyles(styles: Style[]): string[] {
  const names = new Map<Style, string>()
  const taken = new Set<string>()
  const take = (s: Style, name: string) => { names.set(s, name); taken.add(name) }
  const rest: Style[] = []
  let buttons = 0
  for (const s of styles) {
    const heading = tagChars(s, t => HEADING_RE.test(t))
    const action = tagChars(s, t => t === 'button' || t === 'a')
    const weight = (s.desktop ?? s.mobile)!.rep.weight
    if (heading.sum * 2 > totalChars(s)) {
      let level = Number([...heading.per].sort((a, b) => b[1] - a[1])[0]![0].slice(1))
      while (level <= 6 && taken.has(`Heading/H${level}`)) level++
      if (level <= 6) { take(s, `Heading/H${level}`); continue }
    } else if (action.sum * 2 > totalChars(s) && weight >= 600) {
      buttons++
      take(s, buttons === 1 ? 'Label/Button' : `Label/Button ${buttons}`)
      continue
    }
    rest.push(s)
  }
  rest.forEach((s, i) => {
    let name: string
    const display = i === 0 && nameSize(s) >= 32
    const j = display ? -1 : i - (rest[0] && nameSize(rest[0]) >= 32 ? 1 : 0)
    if (display) name = 'Display'
    else if (j < BODY_NAMES.length) name = BODY_NAMES[j]!
    else name = `Caption ${j - BODY_NAMES.length + 2}`
    for (let n = 2; taken.has(name); n++) name = `${name.replace(/ \d+$/, '')} ${n}`
    take(s, name)
  })
  return styles.map(s => names.get(s)!)
}

const lineHeightOf = (g: Group) => g.rep.lineHeightPx

/**
 * 文字樣式（樣式第 2 階段）：每個寬度各自把 run 依字型 / 字重 / 字級 / 行高 / 字距 / 大小寫分群、合併，
 * 再把桌機群跟手機群配成一個樣式，直接把 textStyle 寫回每個 run。
 * 同一個 viewport 可以有多個項目（例如元件 variant 的 root），會合在一起分群。
 */
export function assignTextStyles(pages: { viewport: ViewportKey; root: DrawFrame }[]): { typography: DrawTypographyToken[]; textStyles: DrawTextStyle[] } {
  const usesOf = (vp: ViewportKey) => collect(pages.filter(p => p.viewport === vp).map(p => p.root))
  const du = usesOf('desktop')
  const mu = usesOf('mobile')
  const d = groupRuns(du)
  const m = groupRuns(mu)
  if (!d.groups.length && !m.groups.length) return { typography: [], textStyles: [] }

  // 合併後原始群 → 合併群；配對要用合併後的群
  const merge = (g: { groups: Group[]; of: Map<DrawText, Group> }) => {
    const merged = mergeGroups(g.groups)
    const to = new Map<Group, Group>()
    const byRun = new Map<DrawTextRun, Group>()
    for (const k of merged) for (const r of k.runs) byRun.set(r, k)
    for (const raw of g.groups) to.set(raw, byRun.get(raw.runs[0]!)!)
    return { merged, to }
  }
  const dm = merge(d)
  const mm = merge(m)

  let styles: Style[]
  if (d.groups.length && m.groups.length) {
    styles = pairGroups(
      { groups: dm.merged, of: d.of }, { groups: mm.merged, of: m.of }, du, mu,
      (g, side) => (side === 'd' ? dm : mm).to.get(g)!,
    )
  } else {
    styles = [...dm.merged, ...mm.merged].map(g => (d.groups.length ? { desktop: g } : { mobile: g }))
  }

  styles.sort((a, b) => nameSize(b) - nameSize(a) || totalChars(b) - totalChars(a))
  const names = nameStyles(styles)
  const typography: DrawTypographyToken[] = []
  const textStyles: DrawTextStyle[] = []
  styles.forEach((s, i) => {
    const primary = (s.desktop ?? s.mobile)!
    const mode = (g: Group | undefined) => ({ size: (g ?? primary).rep.fontSize, lineHeight: lineHeightOf(g ?? primary) })
    const tId = `t${i + 1}`
    const sId = `s${i + 1}`
    typography.push({ id: tId, name: names[i]!, desktop: mode(s.desktop), mobile: mode(s.mobile) })
    textStyles.push({
      id: sId, name: names[i]!, typography: tId, families: primary.rep.families, weight: primary.rep.weight, italic: primary.rep.italic,
      letterSpacingPx: primary.rep.letterSpacingPx, textCase: primary.rep.textCase, sample: primary.sample.text,
    })
    for (const g of [s.desktop, s.mobile]) if (g) for (const r of g.runs) r.textStyle = sId
  })
  return { typography, textStyles }
}

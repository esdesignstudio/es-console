import { describe, expect, it } from 'vitest'
import { classifyFileName, groupUploads } from '~~/layers/tools/shared/figma-capture/uploadGroups'

describe('classifyFileName', () => {
  it('分出 label 與 kind', () => {
    expect(classifyFileName('01_首頁_桌機.html')).toEqual({ label: '01_首頁', kind: 'desktop' })
    expect(classifyFileName('01_首頁-mobile.htm')).toEqual({ label: '01_首頁', kind: 'mobile' })
    expect(classifyFileName('01_首頁_m.html')).toEqual({ label: '01_首頁', kind: 'mobile' })
    expect(classifyFileName('menu.html')).toEqual({ label: 'menu', kind: 'auto' })
    expect(classifyFileName('02_選單(展開).html')).toEqual({ label: '02_選單(展開)', kind: 'auto' })
    expect(classifyFileName('03 平台介紹（手機）.html')).toEqual({ label: '03 平台介紹', kind: 'mobile' })
    expect(classifyFileName('Home PC.html')).toEqual({ label: 'Home', kind: 'desktop' })
  })

  it('副檔名不分大小寫；label 變空時用原檔名', () => {
    expect(classifyFileName('A_MOBILE.HTML')).toEqual({ label: 'A', kind: 'mobile' })
    expect(classifyFileName('mobile.html')).toEqual({ label: 'mobile', kind: 'mobile' })
  })

  it('英文關鍵字須整段相等；中段關鍵字不留下多餘分隔符', () => {
    expect(classifyFileName('pcb.html')).toEqual({ label: 'pcb', kind: 'auto' })
    expect(classifyFileName('a_mobile_b.html')).toEqual({ label: 'a_b', kind: 'mobile' })
  })
})

describe('classifyFileName 邊界', () => {
  it('原型成員名稱不是關鍵字', () => {
    expect(classifyFileName('constructor.html')).toEqual({ label: 'constructor', kind: 'auto' })
    expect(classifyFileName('toString_首頁.html')).toEqual({ label: 'toString_首頁', kind: 'auto' })
  })

  it('相鄰關鍵字片段不留雙分隔符（衝突時先到者勝）', () => {
    expect(classifyFileName('a_pc_mobile_b.html')).toEqual({ label: 'a_b', kind: 'desktop' })
  })
})

describe('groupUploads', () => {
  it('同 label 歸一組並用 auto 補空格', () => {
    const g = groupUploads(['01_首頁.html', '01_首頁_桌機.html', '02_選單(展開).html'])
    expect(g.map(x => x.label)).toEqual(['01_首頁', '02_選單(展開)'])
    expect(g[0]!.files.map(f => [f.file.fileName, f.kind])).toEqual([['01_首頁.html', 'mobile'], ['01_首頁_桌機.html', 'desktop']])
    expect(g[1]!.files).toEqual([{ kind: 'auto', file: { fileName: '02_選單(展開).html', index: 2 } }])
  })

  it('同類第二個自成新組', () => {
    expect(groupUploads(['a_手機.html', 'a_mobile.html']).map(x => x.label)).toEqual(['a', 'a (2)'])
  })

  it('兩個都沒關鍵字不互補', () => {
    expect(groupUploads(['b.html', 'b.htm']).map(x => x.label)).toEqual(['b', 'b (2)'])
  })

  it('關鍵字檔先到、auto 後到也會補進去', () => {
    const g = groupUploads(['c_pc.html', 'c.html'])
    expect(g).toHaveLength(1)
    expect(g[0]!.files.map(f => f.kind)).toEqual(['desktop', 'mobile'])
  })

  it('不同組可能同名（同類第二檔的 ` (2)` 與檔名本身就是 `a (2)`）：預覽的 key 不能只用 label', () => {
    const g = groupUploads(['a_桌機.html', 'a-桌機.html', 'a (2)_桌機.html'])
    expect(g.map(x => x.label)).toEqual(['a', 'a (2)', 'a (2)'])
  })
})

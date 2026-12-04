import { describe, expect, it } from 'vitest'
import { flattenSvgForFigma } from '~~/layers/tools/server/utils/figmaCapture/svgFlatten'

/** defs 以外的部分（defs 裡的原件照舊保留，不算） */
const body = (svg: string) => svg.replace(/<defs>[\s\S]*?<\/defs>/g, '')

// cairo 轉出的樣子：整個圖案包在「去色 filter + mask」裡，內容都用 <use xlink:href> 引用
const CAIRO = `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="265" height="60" viewBox="0 0 265 60">
<defs>
<filter id="filter-remove-color" x="0%" y="0%" width="100%" height="100%">
<feColorMatrix color-interpolation-filters="sRGB" values="0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1 0"></feColorMatrix>
</filter>
<clipPath id="clip-1"><rect x="0" y="0" width="265" height="60"></rect></clipPath>
<g id="source-11" clip-path="url(#clip-1)"><path fill-rule="nonzero" fill="rgb(0%, 0%, 0%)" fill-opacity="1" d="M 8 8 L 47 8 L 47 52 L 8 52 Z"></path></g>
<mask id="mask-1"><g filter="url(#filter-remove-color)"><use xlink:href="#source-11"></use></g></mask>
<g id="source-10"><path fill="rgb(20%, 63%, 17%)" d="M 26 16 L 30 20 Z"></path></g>
<g id="source-62"><g mask="url(#mask-1)"><use xlink:href="#source-10"></use></g><path fill="rgb(0%, 0%, 0%)" d="M 54 36 L 60 40 Z"></path></g>
</defs>
<g><use xlink:href="#source-62" x="4" y="2"></use></g>
</svg>`

describe('flattenSvgForFigma', () => {
  it('cairo 的 mask + 去色 filter 改成 clipPath，<use> 展開成實體內容', () => {
    const out = flattenSvgForFigma(CAIRO)
    expect(out.startsWith('<?xml version="1.0"?>')).toBe(true)
    expect(body(out)).not.toMatch(/<use|mask=|filter=/)
    // 兩條路徑都在，use 的 x / y 變成 translate
    expect(body(out)).toContain('d="M 26 16 L 30 20 Z"')
    expect(body(out)).toContain('d="M 54 36 L 60 40 Z"')
    expect(body(out)).toContain('transform="translate(4 2)"')
    // mask 的形狀變成 clipPath 的內容，不帶顏色
    expect(out).toMatch(/<clipPath id="figma-mask-0"><path d="M 8 8 L 47 8 L 47 52 L 8 52 Z" clip-rule="nonzero"\/><\/clipPath>/)
    expect(body(out)).toContain('clip-path="url(#figma-mask-0)"')
  })

  it('沒有 use / mask / filter 的 SVG 原樣回傳', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"></rect></svg>'
    expect(flattenSvgForFigma(svg)).toBe(svg)
  })

  it('看不懂的 mask（沒有去色、內容是黑色）保留原樣，use 照樣展開', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><defs><rect id="r" width="5" height="5"/><mask id="m"><rect width="5" height="5" fill="black"/></mask></defs><g mask="url(#m)"><use href="#r"/></g></svg>'
    const out = flattenSvgForFigma(svg)
    expect(body(out)).toContain('mask="url(#m)"')
    expect(body(out)).not.toContain('<use')
    expect(body(out)).toContain('<rect width="5" height="5"/>')
  })

  it('循環引用不會無限展開；標籤不成對就原樣回傳', () => {
    const loop = '<svg xmlns="http://www.w3.org/2000/svg"><defs><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></defs><use href="#a"/></svg>'
    expect(flattenSvgForFigma(loop)).toContain('<svg')
    const broken = '<svg xmlns="http://www.w3.org/2000/svg"><g><use href="#a"></svg>'
    expect(flattenSvgForFigma(broken)).toBe(broken)
  })
})

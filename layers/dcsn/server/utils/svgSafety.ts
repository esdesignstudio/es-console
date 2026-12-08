// SVG 安全檢查（白名單解析）：Les 決定（2026-12-08 修正第 2 輪）擋掉能執行程式或載入外部資源的 SVG。
// SVG 上傳到客戶站媒體庫後，有人直接開那個網址時，裡面的 script 會在媒體網域執行（stored XSS）。
// 第 1 輪用 regex 黑名單，被 `<é:script>`（非 ASCII 前綴）、XHTML iframe srcdoc、xml-stylesheet 繞過，
// 所以改成：用嚴格的 XML 解析器（saxes，命名空間感知）整檔解析，元素、屬性、網址都走允許清單，
// 判斷一律用解析後的 local name 與 namespace URI。不合格就整檔拒收，不做淨化改寫。
import { SaxesParser, type SaxesAttributeNS, type SaxesTagNS } from 'saxes'

const NS_SVG = 'http://www.w3.org/2000/svg'
const NS_XLINK = 'http://www.w3.org/1999/xlink'
const NS_XML = 'http://www.w3.org/XML/1998/namespace'
const NS_XMLNS = 'http://www.w3.org/2000/xmlns/'

/**
 * 繪圖軟體寫進檔案、瀏覽器完全不處理（不繪製、沒有行為）的命名空間。這些命名空間的「元素」可以出現：
 * Inkscape 的 sodipodi:namedview、inkscape:grid，metadata 裡的 rdf:RDF、cc:Work、dc:title。
 * 其他沒列的命名空間（XHTML、MathML、XSLT、未知的）的元素一律拒收。
 */
const INERT_ELEMENT_NS = new Set([
  'http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd',
  'http://www.inkscape.org/namespaces/inkscape',
  'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  'http://creativecommons.org/ns#',
  'http://purl.org/dc/elements/1.1/',
  'http://purl.org/dc/terms/',
])

/**
 * 允許的 SVG 元素：結構、圖形、文字、漸層、樣式、遮罩、濾鏡。
 * 刻意不收：script、foreignObject、a、animate／set／animateTransform／animateMotion（可以改屬性，例如把 href 改成 javascript:）、
 * feImage（載入外部圖）、iframe 等嵌入、cursor、font 相關、view。
 */
const SVG_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'metadata', 'switch', 'style',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'image',
  'text', 'tspan', 'textPath',
  'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix', 'feDiffuseLighting',
  'feDisplacementMap', 'feDistantLight', 'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR',
  'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset', 'fePointLight', 'feSpecularLighting',
  'feSpotLight', 'feTile', 'feTurbulence',
])

/** 允許的無命名空間屬性（幾何、呈現、漸層、文字、濾鏡）。on* 事件屬性不在清單內。cursor 不收（可以 url() 載入外部檔）。 */
const ATTRS = new Set([
  'id', 'class', 'style', 'lang', 'transform', 'href',
  'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fx', 'fy', 'fr', 'width', 'height', 'd', 'points', 'pathLength',
  'viewBox', 'preserveAspectRatio', 'version', 'baseProfile', 'requiredFeatures', 'requiredExtensions', 'systemLanguage',
  'alignment-baseline', 'baseline-shift', 'clip', 'clip-path', 'clip-rule', 'color', 'color-interpolation',
  'color-interpolation-filters', 'color-rendering', 'direction', 'display', 'dominant-baseline', 'enable-background',
  'fill', 'fill-opacity', 'fill-rule', 'filter', 'flood-color', 'flood-opacity', 'font-family', 'font-size', 'font-size-adjust',
  'font-stretch', 'font-style', 'font-variant', 'font-weight', 'glyph-orientation-horizontal', 'glyph-orientation-vertical',
  'image-rendering', 'isolation', 'kerning', 'letter-spacing', 'lighting-color', 'marker-end', 'marker-mid', 'marker-start',
  'mask', 'mask-type', 'mix-blend-mode', 'opacity', 'overflow', 'paint-order', 'pointer-events', 'shape-rendering',
  'stop-color', 'stop-opacity', 'stroke', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'stroke-opacity', 'stroke-width', 'text-anchor', 'text-decoration', 'text-rendering',
  'transform-origin', 'unicode-bidi', 'vector-effect', 'visibility', 'word-spacing', 'writing-mode',
  'gradientUnits', 'gradientTransform', 'spreadMethod', 'offset', 'patternUnits', 'patternContentUnits', 'patternTransform',
  'clipPathUnits', 'maskUnits', 'maskContentUnits', 'markerUnits', 'markerWidth', 'markerHeight', 'refX', 'refY', 'orient',
  'dx', 'dy', 'rotate', 'textLength', 'lengthAdjust', 'startOffset', 'method', 'spacing', 'side',
  'filterUnits', 'primitiveUnits', 'in', 'in2', 'result', 'mode', 'type', 'values', 'tableValues', 'slope', 'intercept',
  'amplitude', 'exponent', 'operator', 'k1', 'k2', 'k3', 'k4', 'order', 'kernelMatrix', 'divisor', 'bias', 'targetX',
  'targetY', 'edgeMode', 'preserveAlpha', 'surfaceScale', 'diffuseConstant', 'specularConstant', 'specularExponent',
  'kernelUnitLength', 'scale', 'xChannelSelector', 'yChannelSelector', 'stdDeviation', 'azimuth', 'elevation', 'z',
  'pointsAtX', 'pointsAtY', 'pointsAtZ', 'limitingConeAngle', 'radius', 'baseFrequency', 'numOctaves', 'seed', 'stitchTiles',
  'role', 'focusable',
])
/** data-*、aria-* 沒有行為，Figma／設計工具偶爾會帶。 */
const isFreeAttr = (local: string) => /^(?:data|aria)-[a-z0-9_.-]+$/i.test(local)

/** 同檔片段 #id */
const FRAGMENT = /^#[A-Za-z_][\w.:-]*$/
/** <image> 可以內嵌點陣圖（Figma 匯出常見）：只收這四種 base64 的 data URI；不收 data:image/svg+xml 與外部網址。 */
const RASTER_DATA_URI = /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]*$/

class Reject extends Error {}
const reject = (reason: string): never => { throw new Reject(reason) }

/** CSS 檢查（style 屬性與 <style> 內容）：url() 只能指向同檔 #id；@import、expression、javascript:、behavior、-moz-binding、反斜線跳脫一律拒收。 */
function checkCss(css: string, where: string): void {
  if (css.includes('\\')) reject(`${where}含有 CSS 跳脫字元（\\），無法確認安全`)
  if (/@import/i.test(css)) reject(`${where}含有 @import（會載入外部樣式）`)
  if (/expression\s*\(/i.test(css)) reject(`${where}含有 expression()`)
  if (/javascript\s*:/i.test(css)) reject(`${where}含有 javascript:`)
  if (/behavior\s*:|-moz-binding/i.test(css)) reject(`${where}含有 behavior／-moz-binding`)
  for (const m of css.matchAll(/url\s*\(\s*(['"]?)([^'")]*)\1\s*\)/gi)) {
    if (!FRAGMENT.test(m[2]!.trim())) reject(`${where}的 url() 指向外部（${m[2]!.trim().slice(0, 60)}），只能指向同一個檔案裡的 #id`)
  }
  // url( 後面接不成對的寫法（例如沒有右括號）上面的 matchAll 抓不到，直接拒收
  if ((css.match(/url\s*\(/gi) ?? []).length !== [...css.matchAll(/url\s*\(\s*(['"]?)([^'")]*)\1\s*\)/gi)].length) reject(`${where}的 url() 寫法無法辨識`)
}

function checkAttr(el: string, tag: SaxesTagNS, a: SaxesAttributeNS): void {
  if (a.uri === NS_XMLNS) return // 命名空間宣告；元素與屬性另外用解析後的 URI 判斷
  const shown = a.name
  if (/^on/i.test(a.local) && (a.uri === '' || a.uri === NS_SVG)) reject(`<${el}> 的 ${shown} 是事件屬性（打開檔案時會執行程式）`)
  // 編輯器／metadata 命名空間的元素沒有任何行為，它們的一般屬性（sodipodi:namedview 的 pagecolor、rdf 的 about）不用比對清單
  if (tag.uri !== NS_SVG && a.uri === '') return
  if (a.uri === NS_XML) {
    if (a.local === 'space' || a.local === 'lang') return
    return reject(`<${el}> 的屬性 ${shown} 不允許`)
  }
  let isHref = false
  if (a.uri === NS_XLINK) {
    if (a.local === 'title') return
    if (a.local !== 'href') return reject(`<${el}> 的屬性 ${shown} 不允許`)
    isHref = true
  }
  else if (a.uri === '') {
    if (!ATTRS.has(a.local) && !isFreeAttr(a.local)) return reject(`<${el}> 的屬性 ${shown} 不在允許清單內`)
    isHref = a.local === 'href'
  }
  else {
    // 其他命名空間的屬性（inkscape:label、sodipodi:nodetypes 等）瀏覽器不處理，忽略
    return
  }
  const v = a.value
  if (isHref) {
    const val = v.trim()
    if (FRAGMENT.test(val)) return
    if (tag.local === 'image' && RASTER_DATA_URI.test(val)) return
    return reject(`<${el}> 的 ${shown} 指向外部或不是同檔的 #id（${val.slice(0, 60)}）`)
  }
  if (a.local === 'style') return checkCss(v, `<${el}> 的 style 屬性`)
  if (/url\s*\(/i.test(v)) checkCss(v, `<${el}> 的 ${shown}`)
}

/**
 * 檢查 SVG：安全回 null，不合格回中文原因（說明是哪個元素／屬性）。呼叫端只對 SVG 呼叫，並在原因後面接「請轉成 PNG」的建議。
 * 拒收：不是合法 XML／UTF-8、有 DOCTYPE（含 ENTITY）、有 xml 宣告以外的 processing instruction（含 xml-stylesheet）、
 * 根元素不是 SVG 命名空間的 svg、元素不在允許清單、屬性不在允許清單（on* 一律不行）、href 不是同檔 #id、CSS 指向外部。
 */
export function findUnsafeSvg(data: Buffer): string | null {
  let text = data.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(data)) return 'SVG 不是有效的 UTF-8 文字'
  text = text.replace(/^﻿/, '')
  const parser = new SaxesParser({ xmlns: true, position: false })
  let depth = 0
  let sawRoot = false
  const styleStack: boolean[] = []
  let styleText = ''
  try {
    parser.on('error', (e) => { throw new Reject(`SVG 不是合法的 XML（${String(e.message).slice(0, 80)}）`) })
    parser.on('xmldecl', (d) => {
      if (d.encoding && !/^utf-?8$/i.test(d.encoding)) reject(`SVG 宣告的編碼是 ${d.encoding}，只接受 UTF-8`)
    })
    parser.on('doctype', () => reject('SVG 裡有 DOCTYPE（可以定義實體，用來隱藏程式），不允許'))
    parser.on('processinginstruction', (pi) => reject(`SVG 裡有 <?${pi.target}?> 指令（例如 xml-stylesheet 可以套用 XSLT 產生程式），不允許`))
    parser.on('opentag', (tag) => {
      const el = tag.name
      if (depth === 0) {
        if (sawRoot) reject('SVG 有多個根元素')
        sawRoot = true
        if (tag.uri !== NS_SVG || tag.local !== 'svg') reject(`根元素是 <${el}>，不是 SVG 命名空間的 <svg>`)
      }
      depth++
      if (tag.uri === NS_SVG) {
        if (!SVG_ELEMENTS.has(tag.local)) reject(`SVG 裡有不允許的元素 <${el}>`)
      }
      else if (!INERT_ELEMENT_NS.has(tag.uri)) {
        reject(`SVG 裡有不允許的元素 <${el}>（命名空間 ${tag.uri || '無'}）`)
      }
      for (const a of Object.values(tag.attributes)) checkAttr(el, tag, a)
      const isStyle = tag.uri === NS_SVG && tag.local === 'style'
      styleStack.push(isStyle)
      if (isStyle) styleText = ''
    })
    const onText = (t: string) => { if (styleStack.at(-1)) styleText += t }
    parser.on('text', onText)
    parser.on('cdata', onText)
    parser.on('closetag', () => {
      depth--
      if (styleStack.pop()) checkCss(styleText, '<style> 的內容')
    })
    parser.write(text).close()
  }
  catch (e) {
    if (e instanceof Reject) return e.message
    return 'SVG 無法解析'
  }
  if (!sawRoot) return 'SVG 沒有 <svg> 根元素'
  return null
}

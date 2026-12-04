// 外掛 UI（iframe）：連結、版本檢查、擷取列表、下載 DrawDoc 與圖片、顯示進度與結果
import { Api, ApiError, DEFAULT_BASE_URL, PLUGIN_VERSION, SERVERS, type PluginCapture } from './api'
import type { ImportTarget, MainToUi, Phase, RenderResult, UiToMain } from './messages'
import { fitWithin, formatDateTime, sniffImageType, versionStatus } from './render/pure'

const IMAGE_CONCURRENCY = 6
const MAX_IMAGE_SIDE = 4096   // Figma createImage 上限
const IMAGE_FETCH_TIMEOUT_MS = 30_000

const app = document.getElementById('app')!
const send = (m: UiToMain) => parent.postMessage({ pluginMessage: m }, '*')

let api = new Api(DEFAULT_BASE_URL)
let versionWarning = ''
let userName = ''
let importing = false   // 匯入進行中：所有匯入入口都停用，避免同時兩個 render
let styles = true       // 「整理樣式」勾選；回到列表時保留上次的選擇
let components = true   // 「建立元件」勾選；同上
let target: ImportTarget = 'current'   // 匯入到目前頁面或新頁面；同上

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => app.querySelector(sel) as T
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const serverLabel = (baseUrl: string) => SERVERS.find(s => s.baseUrl === baseUrl)?.label ?? baseUrl

function saveSession(token: string) {
  api.token = token
  send({ type: 'storage:set', token, baseUrl: api.baseUrl })
}

/** 401 → 清 token、回連結畫面並回傳 true；其他錯誤回傳 false 由呼叫端顯示。 */
function relinkIfUnauthorized(e: unknown): boolean {
  if (!(e instanceof ApiError && e.status === 401)) return false
  saveSession('')
  showLink('連結已失效，請重新連結')
  return true
}

// ---- 版本 ----

/** true = 可繼續；false = 已顯示阻擋畫面 */
async function checkVersion(): Promise<boolean> {
  versionWarning = ''
  let info
  try {
    info = await api.version()
  } catch (e) {
    showFatal(`無法取得版本資訊：${errText(e)}`)
    return false
  }
  const status = versionStatus(PLUGIN_VERSION, info)
  const download = new URL(info.downloadUrl, api.baseUrl).href
  if (status === 'unsupported') {
    app.innerHTML = `
      <h1>外掛版本過舊</h1>
      <div class="banner error">請到 SC 下載新版外掛（目前 ${esc(PLUGIN_VERSION)}，最低需要 ${esc(info.minSupported)}）。</div>
      <p><a href="${esc(download)}" target="_blank" rel="noopener">下載新版外掛</a></p>
      <p class="muted">下載後在 Figma 選單 Plugins → Development → Import plugin from manifest… 重新匯入 manifest.json。</p>`
    return false
  }
  if (status === 'outdated') {
    versionWarning = `有新版外掛 ${esc(info.latest)}（目前 ${esc(PLUGIN_VERSION)}），<a href="${esc(download)}" target="_blank" rel="noopener">到 SC 下載</a>。`
  }
  return true
}

function showFatal(message: string) {
  app.innerHTML = `
    <h1>ES 網頁轉 Figma</h1>
    <div class="banner error">${esc(message)}</div>
    <div class="row"><button id="retry">重試</button><button id="relink" class="secondary">切換伺服器 / 重新連結</button></div>`
  $('#retry').onclick = () => void start()
  $('#relink').onclick = () => showLink()
}

// ---- 連結畫面 ----

function showLink(notice = '') {
  app.innerHTML = `
    <h1>連結 ES Console</h1>
    ${notice ? `<div class="banner warn">${esc(notice)}</div>` : ''}
    <p class="muted">到 ES Console「工具 → 網頁轉 Figma」頁面取得連結碼，貼到下面。</p>
    <div class="field">
      <label for="server">伺服器</label>
      <select id="server">${SERVERS.map(s => `<option value="${esc(s.baseUrl)}"${s.baseUrl === api.baseUrl ? ' selected' : ''}>${esc(s.label)}（${esc(s.baseUrl)}）</option>`).join('')}</select>
    </div>
    <div class="field">
      <label for="code">連結碼</label>
      <div class="row"><input id="code" autocomplete="off" spellcheck="false"><button id="link">連結</button></div>
    </div>
    <div id="link-error"></div>`
  const input = $<HTMLInputElement>('#code')
  const btn = $<HTMLButtonElement>('#link')
  input.focus()
  input.onkeydown = (e) => { if (e.key === 'Enter') btn.click() }
  btn.onclick = async () => {
    const code = input.value.trim().toUpperCase()
    if (!code) return
    btn.disabled = true
    api = new Api($<HTMLSelectElement>('#server').value)
    try {
      if (!(await checkVersion())) return
      const res = await api.exchange(code)
      userName = res.user.name
      saveSession(res.token)
      await showMain()
    } catch (e) {
      // checkVersion 失敗時已換成錯誤畫面；這裡只處理 exchange 錯誤
      const box = app.querySelector('#link-error')
      if (box) box.innerHTML = `<div class="banner error">${esc(errText(e))}</div>`
      const b = app.querySelector<HTMLButtonElement>('#link')
      if (b) b.disabled = false
    }
  }
}

// ---- 主畫面 ----

async function showMain() {
  app.innerHTML = `
    ${versionWarning ? `<div class="banner warn">${versionWarning}</div>` : ''}
    <div class="head"><h1>匯入擷取</h1><span class="muted">${esc(userName ? `${userName} · ` : '')}${esc(serverLabel(api.baseUrl))}</span></div>
    <div class="field">
      <label class="check"><input type="checkbox" id="opt-styles"${styles ? ' checked' : ''}>整理樣式（顏色變數、文字樣式）</label>
      <label class="check"><input type="checkbox" id="opt-components"${components ? ' checked' : ''}>建立元件（重複區塊、hover 狀態）</label>
    </div>
    <div class="field">
      <label>匯入到</label>
      <label class="check"><input type="radio" name="target" id="opt-current" value="current"${target === 'current' ? ' checked' : ''}>目前所在的頁面（排在原本內容右邊）</label>
      <label class="check"><input type="radio" name="target" id="opt-new" value="new"${target === 'new' ? ' checked' : ''}>新增一頁</label>
    </div>
    <div class="field">
      <label for="import-code">匯入碼</label>
      <div class="row"><input id="import-code" autocomplete="off" spellcheck="false" placeholder="別人分享的匯入碼"><button id="by-code">匯入</button></div>
    </div>
    <div id="main-error"></div>
    <div class="head"><label>我最近的擷取</label><button id="refresh" class="link">重新整理</button></div>
    <div id="captures"><p class="muted">載入中…</p></div>
    <div class="footer"><span class="muted">v${esc(PLUGIN_VERSION)}</span><button id="logout" class="link">中斷連結</button></div>`

  const codeInput = $<HTMLInputElement>('#import-code')
  const byCode = $<HTMLButtonElement>('#by-code')
  codeInput.onkeydown = (e) => { if (e.key === 'Enter') byCode.click() }
  byCode.onclick = () => {
    const code = codeInput.value.trim().toUpperCase()
    if (code) void runImport(() => api.captureByCode(code))
  }
  const stylesBox = $<HTMLInputElement>('#opt-styles')
  stylesBox.onchange = () => { styles = stylesBox.checked }
  const componentsBox = $<HTMLInputElement>('#opt-components')
  componentsBox.onchange = () => { components = componentsBox.checked }
  for (const id of ['#opt-current', '#opt-new']) {
    const r = $<HTMLInputElement>(id)
    r.onchange = () => { if (r.checked) target = r.value as ImportTarget }
  }
  $('#refresh').onclick = () => void loadCaptures()
  $('#logout').onclick = () => { saveSession(''); userName = ''; showLink() }
  await loadCaptures()
}

function mainError(message: string) {
  const box = app.querySelector('#main-error')
  if (box) box.innerHTML = `<div class="banner error">${esc(message)}</div>`
}

async function loadCaptures() {
  const box = app.querySelector('#captures')
  if (!box) return
  box.innerHTML = '<p class="muted">載入中…</p>'
  let captures: PluginCapture[]
  try {
    captures = await api.captures()
  } catch (e) {
    if (!relinkIfUnauthorized(e)) box.innerHTML = `<div class="banner error">${esc(errText(e))}</div>`
    return
  }
  if (!captures.length) {
    box.innerHTML = '<p class="muted">還沒有完成的擷取。先到 ES Console 擷取網頁。</p>'
    return
  }
  box.innerHTML = `<ul class="list">${captures.map((c, i) => `
    <li>
      <div class="meta">
        <div class="url" title="${esc(c.url)}">${esc(c.url)}</div>
        <div class="muted">${esc(formatDateTime(new Date(c.createdAt)))} · ${esc(viewportsLabel(c))} · ${esc(c.importCode)}</div>
      </div>
      <button data-i="${i}">匯入</button>
    </li>`).join('')}</ul>`
  box.querySelectorAll<HTMLButtonElement>('button[data-i]').forEach((b) => {
    const c = captures[Number(b.dataset.i)]!
    b.onclick = () => void runImport(async () => c)
  })
  setImportBusy(importing)
}

function viewportsLabel(c: PluginCapture): string {
  const v = c.viewports ?? {}
  const names = [v.desktop?.ok ? 'Desktop' : '', v.mobile?.ok ? 'Mobile' : ''].filter(Boolean)
  return names.length ? names.join(' + ') : '—'
}

// ---- 匯入 ----

const PHASE_LABEL: Record<Phase, string> = { fonts: '載入字型', styles: '建立變數與文字樣式', components: '建立元件', nodes: '建立圖層', images: '下載圖片', done: '完成' }

function setImportBusy(busy: boolean) {
  importing = busy
  app.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button[data-i], #by-code, #import-code, #opt-styles, #opt-components, #opt-current, #opt-new')
    .forEach((el) => { el.disabled = busy })
}

/** 唯一的匯入入口：一次只跑一個；result / error 訊息回來才解除。 */
async function runImport(getCapture: () => Promise<PluginCapture>) {
  if (importing) return
  setImportBusy(true)
  try {
    const c = await getCapture()
    // 不勾「建立元件」就不帶 components，也不會有 instance 節點
    const doc = await api.draw(c.id, { styles, components })
    showImporting(c)
    send({ type: 'render', captureId: c.id, doc, target })
  } catch (e) {
    setImportBusy(false)
    if (!relinkIfUnauthorized(e)) mainError(errText(e))
  }
}

function showImporting(c: PluginCapture) {
  app.innerHTML = `
    <h1>匯入中</h1>
    <p class="url muted" title="${esc(c.url)}">${esc(c.url)}</p>
    <p id="phase">準備中…</p>
    <progress id="bar" max="1" value="0"></progress>`
}

function showProgress(phase: Phase, done: number, total: number) {
  const label = app.querySelector('#phase')
  const bar = app.querySelector<HTMLProgressElement>('#bar')
  if (!label || !bar) return
  label.textContent = total > 1 || phase === 'images' ? `${PHASE_LABEL[phase]} ${done} / ${total}` : PHASE_LABEL[phase]
  bar.max = Math.max(total, 1)
  bar.value = done
}

function showResult(r: RenderResult) {
  app.innerHTML = `
    <h1>匯入完成</h1>
    <p>已建立 ${r.nodeCount} 個圖層（${target === 'new' ? '新頁面已切換過去' : '放在目前頁面原本內容的右邊'}）。</p>
    ${r.missingFonts.length
      ? `<p>缺少字型，已替代：</p><ul class="plain">${r.missingFonts.map(f => `<li>${esc(f.from)} → ${esc(f.to)}</li>`).join('')}</ul>`
      : '<p class="muted">字型都有找到。</p>'}
    ${r.colorVariables || r.textStyles ? `<p>顏色變數 ${r.colorVariables} 個、文字樣式 ${r.textStyles} 個</p>` : ''}
    ${r.components ? `<p>元件 ${r.components} 組、實例 ${r.instances} 個、有 Hover 的元件 ${r.hoverComponents} 組（在「Components」頁）</p>` : ''}
    ${r.notInstanced ? `<p>${r.notInstanced} 個區塊外觀或結構不一致，沒有轉成實例</p>` : ''}
    ${r.missingComponents ? `<p>${r.missingComponents} 個實例找不到主元件，已畫成灰色方塊（圖層名稱標有「元件遺失」）</p>` : ''}
    ${r.modeFallback ? '<p>這個檔案不能建立兩個變數 mode，已改成桌機、手機各一組文字樣式</p>' : ''}
    ${r.colorLimitExceeded ? '<p>顏色超過 32 個，相近顏色已盡量合併，剩下的照原樣建立</p>' : ''}
    ${r.stylesFailed ? '<p>整理樣式失敗，已改成不套用樣式</p>' : ''}
    ${r.failedOverrides ? `<p>${r.failedOverrides} 個實例覆寫失敗</p>` : ''}
    <p>${r.failedImages ? `失敗圖片：${r.failedImages} 張（圖層名稱標有「圖片失敗」/「SVG 失敗」）` : '<span class="muted">圖片全部成功。</span>'}</p>
    <button id="back">回到列表</button>`
  $('#back').onclick = () => void showMain()
}

function showRenderError(message: string) {
  app.innerHTML = `
    <h1>匯入失敗</h1>
    <div class="banner error">${esc(message)}</div>
    <button id="back">回到列表</button>`
  $('#back').onclick = () => void showMain()
}

// ---- 圖片 ----

async function downloadImages(captureId: string, ids: string[]) {
  const queue = [...ids]
  const worker = async () => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      let bytes: Uint8Array | null = null
      try {
        const img = await api.image(captureId, id, IMAGE_FETCH_TIMEOUT_MS)
        bytes = await toFigmaImage(img.bytes, img.contentType)
      } catch {
        bytes = null
      }
      send({ type: 'image', captureId, imageId: id, bytes })
    }
  }
  await Promise.all(Array.from({ length: Math.min(IMAGE_CONCURRENCY, ids.length) }, worker))
}

async function decode(bytes: Uint8Array, contentType: string): Promise<ImageBitmap | HTMLImageElement> {
  const blob = new Blob([bytes as BlobPart], { type: contentType.split(';')[0] || '' })
  try {
    return await createImageBitmap(blob)
  } catch {
    // SVG 等 createImageBitmap 不吃的格式 → 用 <img> 解碼
    const url = URL.createObjectURL(blob)
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      return img
    } finally {
      URL.revokeObjectURL(url)
    }
  }
}

/** Figma 只吃 PNG / JPEG / GIF 且長邊 ≤ 4096：其他格式或過大的圖轉成 PNG。 */
async function toFigmaImage(bytes: Uint8Array, contentType: string): Promise<Uint8Array | null> {
  const sniffed = sniffImageType(bytes)
  let src: ImageBitmap | HTMLImageElement
  try {
    src = await decode(bytes, contentType)
  } catch {
    return sniffed ? bytes : null
  }
  const w = src instanceof HTMLImageElement ? src.naturalWidth : src.width
  const h = src instanceof HTMLImageElement ? src.naturalHeight : src.height
  if (!w || !h) return sniffed ? bytes : null
  const fit = fitWithin(w, h, MAX_IMAGE_SIDE)
  if (sniffed && fit.scale === 1) return bytes
  const canvas = new OffscreenCanvas(fit.width, fit.height)
  canvas.getContext('2d')!.drawImage(src, 0, 0, fit.width, fit.height)
  const png = await canvas.convertToBlob({ type: 'image/png' })
  return new Uint8Array(await png.arrayBuffer())
}

// ---- 訊息 / 啟動 ----

window.onmessage = (e: MessageEvent) => {
  const m = (e.data as { pluginMessage?: MainToUi } | null)?.pluginMessage
  if (!m) return
  switch (m.type) {
    case 'storage':
      api = new Api(m.baseUrl || DEFAULT_BASE_URL, m.token)
      void afterStorage()
      break
    case 'progress':
      showProgress(m.phase, m.done, m.total)
      break
    case 'need-images':
      void downloadImages(m.captureId, m.imageIds)
      break
    case 'result':
      importing = false
      showResult(m)
      break
    case 'error':
      importing = false
      showRenderError(m.message)
      break
  }
}

async function afterStorage() {
  if (!(await checkVersion())) return
  if (api.token) await showMain()
  else showLink()
}

async function start() {
  app.innerHTML = '<p class="muted">載入中…</p>'
  send({ type: 'storage:get' })
}

void start()

// Figma 主執行緒：保存 token、接 UI 的 render / image 訊息、繪製
import type { MainToUi, UiToMain } from './messages'
import { Renderer } from './render'

const post = (m: MainToUi) => figma.ui.postMessage(m)

figma.showUI(__html__, { width: 380, height: 560, themeColors: true })

let renderer: Renderer | null = null

figma.ui.onmessage = async (msg: UiToMain) => {
  switch (msg.type) {
    case 'storage:get': {
      const [token, baseUrl] = await Promise.all([
        figma.clientStorage.getAsync('token'),
        figma.clientStorage.getAsync('baseUrl'),
      ])
      post({ type: 'storage', token: typeof token === 'string' ? token : '', baseUrl: typeof baseUrl === 'string' ? baseUrl : '' })
      break
    }
    case 'storage:set':
      await Promise.all([
        figma.clientStorage.setAsync('token', msg.token),
        figma.clientStorage.setAsync('baseUrl', msg.baseUrl),
      ])
      break
    case 'render': {
      if (renderer) {
        post({ type: 'error', message: '已經有一個匯入正在進行' })
        break
      }
      renderer = new Renderer(msg.captureId, post)
      try {
        const result = await renderer.render(msg.doc, msg.target ?? 'new')
        post({ type: 'result', ...result })
      } catch (e) {
        post({ type: 'error', message: e instanceof Error ? e.message : String(e) })
      } finally {
        renderer = null
      }
      break
    }
    case 'image':
      if (renderer && renderer.captureId === msg.captureId) renderer.onImage(msg.imageId, msg.bytes)
      break
  }
}

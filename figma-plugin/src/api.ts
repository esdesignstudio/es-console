// UI 端呼叫 ES Console 外掛 API（server/api/figma-plugin/*）。只在 iframe 內執行。
import type { DrawDoc, DrawDocV2 } from '../../layers/tools/shared/figma-capture/types'

/** 外掛本身的版本；要跟 server/utils/figmaCapture/pluginVersion.ts 對得上。 */
export const PLUGIN_VERSION = '3.0.0'

export const SERVERS = [
  { label: '正式', baseUrl: 'https://console.e-s.tw' },
  { label: '開發', baseUrl: 'http://localhost:3061' },
] as const
export const DEFAULT_BASE_URL = SERVERS[0].baseUrl

export interface PluginCapture {
  id: string
  url: string
  createdAt: string
  importCode: string
  viewports?: Partial<Record<'desktop' | 'mobile', { ok?: boolean } | null>>
}
export interface VersionInfo { latest: string; minSupported: string; downloadUrl: string }

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

async function errorMessage(res: Response): Promise<string> {
  try {
    const j = await res.json() as { statusMessage?: string; message?: string }
    return j.statusMessage || j.message || `HTTP ${res.status}`
  } catch {
    return `HTTP ${res.status}`
  }
}

export class Api {
  constructor(public baseUrl: string, public token = '') {}

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined) }
    if (this.token) headers.Authorization = `Bearer ${this.token}`
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}/api/figma-plugin${path}`, { ...init, headers })
    } catch {
      throw new ApiError(0, `無法連線到 ${this.baseUrl}`)
    }
    if (!res.ok) throw new ApiError(res.status, await errorMessage(res))
    return res
  }

  async version(): Promise<VersionInfo> {
    return (await this.request('/version')).json()
  }

  async exchange(code: string): Promise<{ token: string; user: { name: string } }> {
    const res = await this.request('/exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    return res.json()
  }

  async captures(): Promise<PluginCapture[]> {
    return ((await (await this.request('/captures')).json()) as { captures: PluginCapture[] }).captures
  }

  async captureByCode(code: string): Promise<PluginCapture> {
    return (await this.request(`/captures/by-code/${encodeURIComponent(code)}`)).json()
  }

  /** 帶外掛版本讓 server 決定 v1 / v2；styles / components 是匯入前的兩個勾選。 */
  async draw(id: string, opts: { styles: boolean; components: boolean }): Promise<DrawDoc | DrawDocV2> {
    const q = `pluginVersion=${encodeURIComponent(PLUGIN_VERSION)}&styles=${opts.styles ? 1 : 0}&components=${opts.components ? 1 : 0}`
    return (await this.request(`/captures/${encodeURIComponent(id)}/draw?${q}`)).json()
  }

  /** timeoutMs 涵蓋連線與讀完 body；逾時丟 ApiError(0)。 */
  async image(id: string, imageId: string, timeoutMs: number): Promise<{ bytes: Uint8Array; contentType: string }> {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const res = await this.request(`/captures/${encodeURIComponent(id)}/images/${encodeURIComponent(imageId)}`, { signal: ctrl.signal })
      return { bytes: new Uint8Array(await res.arrayBuffer()), contentType: res.headers.get('Content-Type') ?? '' }
    } catch (e) {
      if (ctrl.signal.aborted) throw new ApiError(0, '下載圖片逾時')
      throw e
    } finally {
      clearTimeout(timer)
    }
  }
}

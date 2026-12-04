import { vi } from 'vitest'

export interface FakeEvent {
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  parts?: { name: string; filename?: string; data: Buffer }[] | undefined
  headers: Record<string, string>
}

export class HttpError extends Error {
  constructor(readonly statusCode: number, readonly statusMessage: string) { super(statusMessage) }
}

/** 把 Nitro 自動匯入的全域換成最小替身，讓 API handler 能在 Vitest 內直接呼叫。 */
export function stubNitroGlobals(config: Record<string, unknown> = {}): { config: Record<string, unknown> } {
  const state = { config }
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('defineTask', (def: unknown) => def)
  vi.stubGlobal('useRuntimeConfig', () => state.config)
  vi.stubGlobal('getRouterParam', (e: FakeEvent, name: string) => e.params?.[name])
  vi.stubGlobal('getQuery', (e: FakeEvent) => e.query ?? {})
  vi.stubGlobal('readBody', async (e: FakeEvent) => e.body)
  vi.stubGlobal('readMultipartFormData', async (e: FakeEvent) => e.parts)
  vi.stubGlobal('getRequestHeader', (e: FakeEvent, k: string) => e.headers[k.toLowerCase()])
  vi.stubGlobal('setHeader', (e: FakeEvent, k: string, v: string) => { e.headers[k] = v })
  vi.stubGlobal('sendStream', (_e: FakeEvent, s: NodeJS.ReadableStream) => s)
  vi.stubGlobal('createError', (o: { statusCode: number; statusMessage: string }) => new HttpError(o.statusCode, o.statusMessage))
  return state
}

export function fakeEvent(partial: Partial<FakeEvent> = {}): FakeEvent {
  return { headers: {}, ...partial }
}

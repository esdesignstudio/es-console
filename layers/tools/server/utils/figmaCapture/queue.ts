/**
 * 擷取佇列：併發 1、FIFO。
 * runner 由 Task 9 以 setCaptureRunner 註冊；未註冊前 enqueue 只保留等待。
 */
type Runner = (id: string) => Promise<void>

let runner: Runner | null = null
let running: string | null = null
const waiting: string[] = []

async function drain(): Promise<void> {
  if (running || !runner) return
  const id = waiting.shift()
  if (!id) return
  running = id
  try {
    await runner(id)
  } catch (e: any) {
    // runner 自己負責寫失敗狀態，這裡只記 log
    console.error('[figma-capture] runner 例外:', e?.message || e)
  } finally {
    running = null
    void drain()
  }
}

export function enqueueCapture(id: string): void {
  waiting.push(id)
  void drain()
}

export function setCaptureRunner(fn: Runner): void {
  runner = fn
  void drain()
}

export function queueSnapshot(): { running: string | null; waiting: string[] } {
  return { running, waiting: [...waiting] }
}

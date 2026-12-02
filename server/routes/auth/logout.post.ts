export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  await clearConsoleUser(event)
  return { ok: true }
})

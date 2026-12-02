export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const { sub, name } = await requireConsoleUser(event)
  return { sub, name }
})

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const body = parseDcsnCreateBody(await readBody(event))
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return createDcsnSite(dcsnDepsOf(event, user), body)
})

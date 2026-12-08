export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const hours = parseDcsnHours(await readBody(event))
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return openDcsnSite(dcsnDepsOf(event, user), String(getRouterParam(event, 'id')), hours)
})

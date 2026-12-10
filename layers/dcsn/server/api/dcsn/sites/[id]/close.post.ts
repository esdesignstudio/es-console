export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return closeDcsnSite(dcsnDepsOf(event, user), String(getRouterParam(event, 'id')))
})

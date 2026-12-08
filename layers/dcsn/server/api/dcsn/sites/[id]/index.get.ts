export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return getDcsnSite(dcsnDepsOf(event, user), String(getRouterParam(event, 'id')))
})

export default defineEventHandler(async (event) => {
  const user = await requireConsoleUser(event)
  const patch = parseDcsnPatchBody(await readBody(event))
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return updateDcsnSite(dcsnDepsOf(event, user), String(getRouterParam(event, 'id')), patch)
})

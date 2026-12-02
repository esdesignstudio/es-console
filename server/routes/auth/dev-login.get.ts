// 開發用假登入：只在 `nuxt dev` 且 DEV_FAKE_LOGIN=1 時存在，其他情況一律 404。
export default defineEventHandler(async (event) => {
  if (!import.meta.dev || !useRuntimeConfig(event).devFakeLogin) {
    throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  }
  setResponseHeader(event, 'Cache-Control', 'no-store')
  await setConsoleUser(event, { sub: 'dev', name: '開發者' })
  return sendRedirect(event, '/', 302)
})

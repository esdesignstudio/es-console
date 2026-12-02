import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const rootDir = fileURLToPath(new URL('.', import.meta.url)).replace(/\/$/, '')

export default defineConfig({
  resolve: { alias: { '~~': rootDir, '~': `${rootDir}/app` } },
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
})

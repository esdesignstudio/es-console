// 打包 Figma 外掛：src/main.ts → dist/code.js；src/ui.ts inline 進 dist/ui.html（Figma 只吃單一 HTML 檔）。
// 用法：node build.mjs [--watch]
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const root = dirname(fileURLToPath(import.meta.url))
const dist = join(root, 'dist')
const watch = process.argv.includes('--watch')

// Figma 主執行緒沙箱的 JS 支援度較保守 → es2017；UI 在一般瀏覽器 iframe → es2020
const mainOptions = {
  entryPoints: [join(root, 'src/main.ts')],
  outfile: join(dist, 'code.js'),
  bundle: true,
  format: 'iife',
  target: 'es2017',
  logLevel: 'info',
}

const uiOptions = {
  entryPoints: [join(root, 'src/ui.ts')],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  write: false,
  logLevel: 'info',
  plugins: [{
    name: 'inline-ui-html',
    setup(build) {
      build.onEnd(async (result) => {
        if (result.errors.length) return
        const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
        const html = await readFile(join(root, 'src/ui.html'), 'utf8')
        if (!html.includes('<!-- UI_SCRIPT -->')) throw new Error('src/ui.html 缺少 <!-- UI_SCRIPT --> 佔位')
        await writeFile(join(dist, 'ui.html'), html.replace('<!-- UI_SCRIPT -->', () => `<script>${js}</script>`))
      })
    },
  }],
}

await mkdir(dist, { recursive: true })
if (watch) {
  const ctxs = await Promise.all([esbuild.context(mainOptions), esbuild.context(uiOptions)])
  await Promise.all(ctxs.map(c => c.watch()))
  console.log('watching… (src/ui.html 改動需重存任一 .ts 才會重建)')
} else {
  await Promise.all([esbuild.build(mainOptions), esbuild.build(uiOptions)])
}

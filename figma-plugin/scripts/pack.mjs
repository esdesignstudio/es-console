// 把 manifest.json + dist/ 打包成 layers/tools/public/downloads/es-html-to-figma.zip（解壓後是 es-html-to-figma/ 資料夾）。
// 需要先 build（`pnpm --dir figma-plugin run pack:zip` 會先跑 build）。
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, '..', 'layers', 'tools', 'public', 'downloads', 'es-html-to-figma.zip')
const NAME = 'es-html-to-figma'

for (const f of ['manifest.json', 'dist/code.js', 'dist/ui.html']) {
  if (!existsSync(join(root, f))) throw new Error(`缺少 ${f}，請先執行 build`)
}

const stage = mkdtempSync(join(tmpdir(), 'es-figma-pack-'))
try {
  const dir = join(stage, NAME)
  mkdirSync(join(dir, 'dist'), { recursive: true })
  cpSync(join(root, 'manifest.json'), join(dir, 'manifest.json'))
  cpSync(join(root, 'dist/code.js'), join(dir, 'dist/code.js'))
  cpSync(join(root, 'dist/ui.html'), join(dir, 'dist/ui.html'))
  mkdirSync(dirname(out), { recursive: true })
  rmSync(out, { force: true })
  // -X：不寫入 macOS 額外屬性（解壓後不會冒出 __MACOSX）
  execFileSync('zip', ['-r', '-X', out, NAME], { cwd: stage, stdio: 'inherit' })
  console.log(`→ ${out}`)
} finally {
  rmSync(stage, { recursive: true, force: true })
}

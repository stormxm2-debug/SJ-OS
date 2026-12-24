// bojang114 자동 조회 워커 빌드 — src/*.ts → dist/*.js (CommonJS, Node 20+)
// playwright 는 external 로 두고 npm install 로 해결한다.
import { build } from 'esbuild'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const workerRoot = resolve(here, '..')
const repoRoot = resolve(workerRoot, '..', '..')

await build({
  entryPoints: [resolve(workerRoot, 'src/index.ts'), resolve(workerRoot, 'src/record.ts')],
  outdir: resolve(workerRoot, 'dist'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: false,
  logLevel: 'info',
  external: ['playwright'],
  alias: {
    '@shared': resolve(repoRoot, 'src/shared')
  }
})

console.log('빌드 완료: workers/bojang114-worker/dist/index.js, dist/record.js')

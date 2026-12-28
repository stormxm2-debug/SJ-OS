// KB 자동화 워커 빌드 — src/*.ts → dist/*.js (CommonJS, Node 20+)
// 무거운 런타임 의존성(playwright·pdf-lib·supabase-js)은 external 로 두고 npm install 로 해결한다.
import { build } from 'esbuild'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const workerRoot = resolve(here, '..')
const repoRoot = resolve(workerRoot, '..', '..')

const common = {
  entryPoints: [
    resolve(workerRoot, 'src/index.ts'),
    resolve(workerRoot, 'src/record.ts'),
    resolve(workerRoot, 'src/enfaxOtpToken.ts')
  ],
  outdir: resolve(workerRoot, 'dist'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: false,
  logLevel: 'info',
  external: ['playwright', 'pdf-lib', '@pdf-lib/fontkit', '@supabase/supabase-js'],
  alias: {
    '@shared': resolve(repoRoot, 'src/shared'),
    '@renderer': resolve(repoRoot, 'src/renderer/src')
  },
  plugins: [
    {
      // 앱의 브라우저용 pdfFill(?url 폰트 에셋·pdfjs 지연 로드)은 워커에서 쓰지 않는다 —
      // 워커는 pdfStamp.ts 가 pdf-lib 로 직접 그린다. 지연 import 만 stub 처리.
      name: 'stub-browser-pdffill',
      setup(b) {
        b.onResolve({ filter: /files\/pdfFill$/ }, () => ({ path: 'pdfFill-stub', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'export const fillPdf = async () => { throw new Error("worker 에서는 pdfStamp.ts 를 사용합니다") }',
          loader: 'js'
        }))
      }
    }
  ]
}

await build(common)
console.log('빌드 완료: workers/kb-automation/dist/index.js, dist/record.js, dist/enfaxOtpToken.js')

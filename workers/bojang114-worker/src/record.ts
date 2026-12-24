import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { loadConfig, loadDotEnvFile } from './config'
import { redactUrl } from './mask'

/**
 * `npm run record` — Playwright codegen 으로 bojang114/오마이매니저 화면을 1회 기록한다.
 *
 * - 열린 Chrome 창에서 직접 로그인 → 한장 보험료 비교 화면 → 플랜 검색어 입력·조회까지 눌러 본다.
 * - 결과: recordings/bojang114.recorded.js (.gitignore 대상 — 비밀번호·고객정보가 들어갈 수 있음, 절대 커밋 금지)
 * - 기록이 끝나면 Claude Code 에게 bojang-selectors.example.json 구조의 bojang-selectors.json 으로
 *   변환을 요청한다(셀렉터만 — 아이디·비밀번호·고객정보는 넣지 않음).
 */

const argv = process.argv.slice(2)
const baseDir = resolve(__dirname, '..')
const env = process.env as Record<string, string | undefined>
loadDotEnvFile(resolve(baseDir, '.env'), env)
const cfg = loadConfig(env, { baseDir })

const urlArg = argv.find((a) => /^https?:\/\//i.test(a))
const url = urlArg ?? cfg.portalUrl
const outArg = argv.find((a) => !a.startsWith('--') && a !== urlArg)
const outPath = resolve(baseDir, outArg ?? 'recordings/bojang114.recorded.js')
if (!existsSync(dirname(outPath))) mkdirSync(dirname(outPath), { recursive: true })

console.log('──────────────────────────────────────────────────────────────')
console.log(' bojang114 / 오마이매니저 화면 1회 기록 (playwright codegen)')
console.log('  · 창이 열리면 직접 로그인 → 한장 보험료 비교 화면 → 검색어 입력·조회 순서로 눌러 보세요.')
console.log('  · ⚠ 기록 파일에는 개인정보가 들어갈 수 있습니다 — 절대 커밋하지 마세요(.gitignore 처리됨).')
console.log(`  · 기록 파일: ${outPath}`)
console.log(`  · 시작 주소: ${redactUrl(url)}`)
console.log('  · 기록이 끝나면 창을 닫으세요.')
console.log('──────────────────────────────────────────────────────────────')

const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const args = ['playwright', 'codegen', '--target=javascript', '--channel=chrome', '-o', outPath]
if (cfg.headless) args.push('--save-storage=.bojang-codegen-state.json')
args.push(url)
const res = spawnSync(npxCmd, args, { stdio: 'inherit', cwd: baseDir, shell: process.platform === 'win32' })

if (res.status !== 0) {
  console.error('플레이어 코드젠 실행에 실패했습니다. workers/bojang114-worker 에서 `npm install` 후 다시 시도해 주세요.')
  process.exit(res.status ?? 1)
}

console.log('')
console.log(`기록 파일을 저장했습니다: ${outPath}`)
console.log('이제 클로드 코드에게 아래처럼 한 줄로 요청하세요:')
console.log('')
console.log(
  '  "workers/bojang114-worker/recordings/bojang114.recorded.js 를 읽고 bojang-selectors.example.json 구조의 bojang-selectors.json 으로 변환해줘. 비밀번호·아이디·고객정보는 넣지 말고 로그인/검색 셀렉터와 JWT 경로만 남겨줘."'
)
console.log('')

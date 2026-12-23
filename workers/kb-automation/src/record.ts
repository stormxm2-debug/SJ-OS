import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { KB_PORTAL_URL } from './kbFlow'

/**
 * `npm run record` — Playwright codegen 으로 KB스마트비서 화면을 1회 기록한다.
 *
 * 기록된 JS(kb-flow.recorded.js)에는 로그인 아이디/비밀번호·OTP·고객정보가 들어갈 수 있으므로
 * .gitignore 대상이며, 절대 커밋하지 않는다. 기록이 끝나면 클로드 코드(또는 본인)에게
 * "kb-flow.recorded.js 를 kb-flow.example.json 구조의 kb-flow.json 으로 변환해줘" 라고 하면 된다.
 */

const args = process.argv.slice(2)
const url = args.find((a) => /^https?:\/\//i.test(a)) ?? KB_PORTAL_URL
const outArg = args.find((a) => !/^https?:\/\//i.test(a) && !a.startsWith('--')) ?? 'kb-flow.recorded.js'
const baseDir = resolve(__dirname, '..')
const outPath = resolve(baseDir, outArg)

console.log('──────────────────────────────────────────────────────────────')
console.log(' KB스마트비서 화면 1회 기록 (playwright codegen)')
console.log('  · 창이 열리면 직접 로그인 → OTP → 고객등록 메뉴 → 고객정보 입력 → 동의서 다운로드')
console.log('    → (최종 제출 버튼은 기록만 하고 실제 누르지 않아도 됩니다) 순서로 눌러 보세요.')
console.log('  · ⚠ 기록 파일에는 개인정보가 들어갈 수 있습니다 — 절대 커밋하지 마세요(.gitignore 처리됨).')
console.log(`  · 기록 파일: ${outPath}`)
console.log('  · 기록이 끝나면 창을 닫으세요.')
console.log('──────────────────────────────────────────────────────────────')

const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx'
const res = spawnSync(
  npxCmd,
  ['playwright', 'codegen', '--target=javascript', '--channel=chrome', '-o', outPath, url],
  { stdio: 'inherit', cwd: baseDir, shell: process.platform === 'win32' }
)

if (res.status !== 0) {
  console.error('플레이어 코드젠 실행에 실패했습니다. workers/kb-automation 에서 `npm install` 후 다시 시도해 주세요.')
  process.exit(res.status ?? 1)
}

console.log('')
console.log(`기록 파일을 저장했습니다: ${outPath}`)
console.log('이제 클로드 코드에게 아래처럼 한 줄로 요청하세요:')
console.log('')
console.log('  "workers/kb-automation/kb-flow.recorded.js 를 읽고 kb-flow.example.json 구조의 kb-flow.json 으로 변환해줘. 비밀번호·OTP·고객정보는 kb-flow.json 에 넣지 말고 셀렉터만 남겨줘."')
console.log('')

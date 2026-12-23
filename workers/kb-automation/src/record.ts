import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  registrationInsurerBySlug,
  registrationInsurerDef,
  type RegistrationInsurerDef
} from '../../../src/shared/insurance/registrationInsurerRegistry'
import { loadDotEnvFile } from './config'
import { loadInsurerConfigs } from './insurerConfig'
import { KB_PORTAL_URL } from './kbFlow'

/**
 * `npm run record` — Playwright codegen 으로 보험사 포털 화면을 1회 기록한다.
 *
 * - KB손해보험(기본): `npm run record` → kb-flow.recorded.js (기존과 동일)
 * - 다른 보험사: `npm run record -- --insurer 삼성손해` → flows/samsung.recorded.js
 *   (portalUrl 은 insurers.config.json 의 해당 항목에서 읽는다 — 없으면 인자로 URL 을 넘긴다)
 *
 * 기록된 JS 에는 로그인 아이디/비밀번호·OTP·고객정보가 들어갈 수 있으므로
 * .gitignore 대상이며, 절대 커밋하지 않는다. 기록이 끝나면 클로드 코드(또는 본인)에게
 * "flows/samsung.recorded.js 를 kb-flow.example.json 구조의 flows/samsung.flow.json 으로 변환해줘" 라고 하면 된다.
 */

const argv = process.argv.slice(2)
const baseDir = resolve(__dirname, '..')
loadDotEnvFile(resolve(baseDir, '.env'))

function takeOption(name: string): string | undefined {
  const eqPrefix = `${name}=`
  const eq = argv.find((a) => a.startsWith(eqPrefix))
  if (eq) return eq.slice(eqPrefix.length).trim()
  const idx = argv.indexOf(name)
  if (idx >= 0 && idx + 1 < argv.length && !argv[idx + 1].startsWith('--')) return argv[idx + 1].trim()
  return undefined
}

function positionals(): string[] {
  const out: string[] = []
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--insurer') {
      i += 1
      continue
    }
    if (a.startsWith('--')) continue
    out.push(a)
  }
  return out
}

let def: RegistrationInsurerDef | undefined
let insurerConfig: ReturnType<typeof loadInsurerConfigs>[number] | undefined
const insurerArg = takeOption('--insurer')
if (insurerArg) {
  def = registrationInsurerDef(insurerArg) ?? registrationInsurerBySlug(insurerArg)
  if (!def) {
    console.error(`보험사 '${insurerArg}' 를 카탈로그에서 찾지 못했습니다. 예: kb손해 · 삼성손해 · 현대손해`)
    process.exit(1)
  }
  try {
    insurerConfig = loadInsurerConfigs(baseDir, process.env).find((i) => i.key === def!.key)
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exit(1)
  }
}

const positional = positionals()
const urlArg = positional.find((a) => /^https?:\/\//i.test(a))
let url = urlArg
if (!url) {
  if (insurerConfig?.portalUrl) url = insurerConfig.portalUrl
  else if (!def || def.key === 'kb손해') url = KB_PORTAL_URL
}
if (!url) {
  console.error(
    `${def?.name ?? ''} 포털 주소(portalUrl)가 없습니다. insurers.config.json 의 해당 항목에 portalUrl 을 넣거나, 인자로 URL 을 넘겨 주세요.`
  )
  process.exit(1)
}

const defaultOut = def && def.key !== 'kb손해' ? `flows/${def.slug}.recorded.js` : 'kb-flow.recorded.js'
const outArg = positional.find((a) => !/^https?:\/\//i.test(a)) ?? defaultOut
const outPath = resolve(baseDir, outArg)
if (!existsSync(dirname(outPath))) mkdirSync(dirname(outPath), { recursive: true })
const flowFileName = def && def.key !== 'kb손해' ? outArg.replace(/\.recorded\.js$/i, '.flow.json') : 'kb-flow.json'

console.log('──────────────────────────────────────────────────────────────')
console.log(` ${def ? def.name : 'KB스마트비서'} 화면 1회 기록 (playwright codegen)`)
console.log('  · 창이 열리면 직접 로그인 → OTP → 고객등록 메뉴 → 고객정보 입력 → 동의서 다운로드')
console.log('    → (최종 제출 버튼은 기록만 하고 실제 누르지 않아도 됩니다) 순서로 눌러 보세요.')
console.log('  · ⚠ 기록 파일에는 개인정보가 들어갈 수 있습니다 — 절대 커밋하지 마세요(.gitignore 처리됨).')
console.log(`  · 기록 파일: ${outPath}`)
console.log(`  · 포털 주소: ${url}`)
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
if (def && def.key !== 'kb손해') {
  console.log(
    `  "${outArg} 를 읽고 kb-flow.example.json 구조의 ${flowFileName} 으로 변환해줘. 맨 위에 \\"insurerKey\\": \\"${def.key}\\", \\"portalUrl\\": \\"${url}\\" 를 넣고, 비밀번호·OTP·고객정보는 넣지 말고 셀렉터만 남겨줘."`
  )
} else {
  console.log(
    '  "workers/kb-automation/kb-flow.recorded.js 를 읽고 kb-flow.example.json 구조의 kb-flow.json 으로 변환해줘. 비밀번호·OTP·고객정보는 kb-flow.json 에 넣지 말고 셀렉터만 남겨줘."'
  )
}
console.log('')

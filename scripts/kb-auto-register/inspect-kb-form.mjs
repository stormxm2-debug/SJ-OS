#!/usr/bin/env node
/**
 * KB손보 고객등록 화면 — 1회 셀렉터 추출 도우미 (오프라인 CLI).
 *
 * KB GA 포털(nsales.kbinsure.co.kr)은 MiAgent + 등록PC 확인 뒤에만 고객등록 화면이 보이므로,
 * 실제 input/select/textarea 의 라벨·name·id/type 구조만 세종님 PC의 브라우저에서 1회 뽑아
 * `kb-selectors.json` 으로 만든다. **개인정보 값(value)은 읽지도, 저장하지도 않는다.**
 *
 * 사용법 (리포지토리 루트에서):
 *  1) 콘솔 스니펫 받기
 *       node scripts/kb-auto-register/inspect-kb-form.mjs --print-snippet
 *     → KB 고객등록 화면의 Chrome/Edge DevTools Console 에 붙여넣고 Enter
 *     → 필드 구조 JSON 이 출력되고 클립보드에 복사됨. 파일로 저장:
 *       (콘솔에서) copy(...) 되었으니 메모장에 붙여 `kb-raw.json` 으로 저장
 *
 *  2) JSON → kb-selectors.json 변환
 *       node scripts/kb-auto-register/inspect-kb-form.mjs kb-raw.json
 *     → 같은 폴더에 kb-selectors.json 생성 (또는 --out 경로)
 *
 *  3) SJ INVEST 데스크톱 앱 설정 폴더에 바로 설치 (선택)
 *       node scripts/kb-auto-register/inspect-kb-form.mjs kb-raw.json --install
 *     → 앱의 "고급: kb-selectors.json" 칸에 붙여넣고 [설정 저장] 해도 동일하다.
 *
 * ⚠ 이 도구는 셀렉터 설정 파일만 만든다. 고객 값·주민번호는 어디에도 쓰지 않는다.
 */
import { build } from 'esbuild'
import { mkdtemp, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { tmpdir, homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..', '..')

async function loadShared() {
  const bundled = await build({
    entryPoints: [resolve(root, 'src/shared/insurerAutoRegister/kbInsure.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent'
  })
  const dir = await mkdtemp(join(tmpdir(), 'sj-kb-auto-register-'))
  const file = join(dir, 'kbInsure.mjs')
  await writeFile(file, bundled.outputFiles[0].text, 'utf8')
  return import(pathToFileURL(file).href)
}

function help() {
  console.log(`KB손보 고객등록 셀렉터 추출 도우미

  node scripts/kb-auto-register/inspect-kb-form.mjs --print-snippet
      Chrome/Edge DevTools 콘솔에 붙여넣을 1줄 스니펫을 출력합니다.

  node scripts/kb-auto-register/inspect-kb-form.mjs <kb-raw.json> [--out <kb-selectors.json>] [--install] [--user-data-dir <dir>]
      콘솔에서 복사한 필드 구조 JSON 을 kb-selectors.json 으로 변환합니다.
      --install : SJ INVEST 데스크톱 앱의 userData 폴더(kb-auto-register/)에 바로 저장

  개인정보 값은 추출·저장하지 않습니다 (라벨·name·id·type 구조만).`)
}

function defaultUserDataDir() {
  const appFolder = 'sj-ai-company' // Electron app.getName() 기본값 (package.json name)
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    return join(base, appFolder)
  }
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', appFolder)
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), appFolder)
}

const args = process.argv.slice(2)
if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
  help()
  process.exit(0)
}

const shared = await loadShared()

if (args.includes('--print-snippet')) {
  console.log(shared.buildKbExtractConsoleSnippet())
  process.exit(0)
}

const inputPath = args.find((a) => !a.startsWith('--'))
if (!inputPath) {
  console.error('입력 JSON 파일 경로가 필요합니다. --help 참고')
  process.exit(1)
}
const flagValue = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

let raw
try {
  raw = JSON.parse(await readFile(resolve(process.cwd(), inputPath), 'utf8'))
} catch (e) {
  console.error(`JSON 을 읽지 못했습니다: ${e instanceof Error ? e.message : e}`)
  process.exit(1)
}

const built = shared.buildKbSelectorsFromRaw(raw)
const outPath = resolve(process.cwd(), flagValue('--out') || join(dirname(resolve(process.cwd(), inputPath)), 'kb-selectors.json'))
await writeFile(outPath, JSON.stringify(built.config, null, 2), 'utf8')

console.log(`✅ kb-selectors.json 생성: ${outPath}`)
console.log(`   매핑된 셀렉터 ${built.mappedCount}개 — 키: ${Object.keys(built.config.fields).join(', ') || '(없음)'}`)
if (built.unmapped.length > 0) {
  console.log(`   자동 매핑 안 된 칸 ${built.unmapped.length}개:`)
  for (const u of built.unmapped.slice(0, 20)) {
    console.log(`     - [${u.tag}${u.type ? '/' + u.type : ''}] ${u.label || '(라벨 없음)'}${u.key ? ` (힌트: ${u.key})` : ''}`)
  }
  console.log('   → 필요하면 위 파일의 fields 에 셀렉터를 직접 추가하세요. 예: "address": ["#addr1"]')
}

if (args.includes('--install')) {
  const userData = flagValue('--user-data-dir') || defaultUserDataDir()
  const destDir = join(userData, 'kb-auto-register')
  await mkdir(destDir, { recursive: true })
  const dest = join(destDir, 'kb-selectors.json')
  await copyFile(outPath, dest)
  console.log(`✅ SJ INVEST 데스크톱 앱 설정에 설치: ${dest}`)
}

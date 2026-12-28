import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import {
  registrationInsurerBySlug,
  registrationInsurerDef,
  type RegistrationInsurerDef
} from '../../../src/shared/insurance/registrationInsurerRegistry'
import { loadDotEnvFile } from './config'
import { loadInsurerConfigs } from './insurerConfig'
import { KB_PORTAL_URL } from './kbFlow'
import { hasRecordedActions, maskRecording } from './recordMask'

/**
 * `npm run record` — Playwright codegen 으로 보험사 포털 화면을 1회 기록한다.
 *
 * - KB손해보험(기본): `npm run record` → kb-flow.recorded.js (기존과 동일)
 * - 다른 보험사: `npm run record -- --insurer 삼성손해` → flows/samsung.recorded.js
 *   (portalUrl 은 insurers.config.json 의 해당 항목에서 읽는다 — 없으면 인자로 URL 을 넘긴다)
 * - 더블클릭용: `record-screen.bat` → `node dist/record.js --menu`
 *   번호로 화면을 고르고, 끝나면 개인정보를 가린 글이 메모장으로 열린다(recordMask.ts).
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

/** playwright 를 직접 실행한다 — npx·셸을 거치지 않아 폴더 이름의 빈칸이나 주소의 & 때문에 깨지지 않는다. */
function runCodegen(outPath: string, url: string): number {
  const cli = join(dirname(require.resolve('playwright/package.json')), 'cli.js')
  const res = spawnSync(process.execPath, [cli, 'codegen', '--target=javascript', '--channel=chrome', '-o', outPath, url], {
    stdio: 'inherit',
    cwd: baseDir
  })
  return res.status ?? 1
}

interface MenuItem {
  label: string
  /** 보험사 정규화 키. 비면 이름을 물어본다 */
  key?: string
  /** KB 보장분석이면 'analysis' — 파일 이름과 안내가 달라진다 */
  screen: 'analysis' | 'registration'
}

const MENU: MenuItem[] = [
  { label: 'KB 보장분석', key: 'kb손해', screen: 'analysis' },
  { label: 'DB손해보험 고객등록', key: 'db손해', screen: 'registration' },
  { label: '흥국화재 고객등록', key: '흥국손해', screen: 'registration' },
  { label: '삼성화재 고객등록', key: '삼성손해', screen: 'registration' },
  { label: '다른 보험사 고객등록', screen: 'registration' }
]

const STEPS: Record<MenuItem['screen'], string[]> = {
  analysis: [
    '평소처럼 로그인하고 인증번호를 넣습니다.',
    '보장분석 화면으로 가서 고객을 찾습니다.',
    '고객 이름이 보이면 그 이름을 한 번 누릅니다(고객이 맞는지 확인할 자리입니다).',
    '보장분석표를 PDF로 저장하거나 인쇄 창을 엽니다.',
    '크롬 창을 닫습니다.'
  ],
  registration: [
    '평소처럼 로그인하고 인증번호를 넣습니다.',
    '고객등록 화면에서 고객정보를 넣습니다.',
    '동의서를 출력(저장)합니다.',
    '마지막 [저장]은 실제로 등록되니, 등록할 고객이 아니면 누르지 않습니다.',
    '크롬 창을 닫습니다.'
  ]
}

async function runMenu(): Promise<number> {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const ask = async (q: string): Promise<string> => (await rl.question(q)).trim()
  try {
    console.log('')
    console.log(' 보험사 화면 기록 - 어떤 화면을 기록할까요?')
    MENU.forEach((m, i) => console.log(`   ${i + 1}. ${m.label}`))
    let item: MenuItem | undefined
    while (!item) item = MENU[Number(await ask(' 번호를 적고 Enter: ')) - 1]

    let insurer = item.key ? registrationInsurerDef(item.key) : undefined
    while (!insurer) {
      const name = await ask(' 보험사 이름(예: 현대해상): ')
      insurer = registrationInsurerDef(name) ?? registrationInsurerBySlug(name)
      if (!insurer) console.log(' 목록에 없는 이름입니다. 다시 적어 주세요.')
    }

    let portal = insurer.key === 'kb손해' ? KB_PORTAL_URL : ''
    if (!portal) {
      try {
        portal = loadInsurerConfigs(baseDir, process.env).find((x) => x.key === insurer!.key)?.portalUrl ?? ''
      } catch {
        // 설정 파일이 잘못돼도 주소를 직접 받아 기록은 할 수 있다
      }
    }
    while (!/^https?:\/\//i.test(portal)) portal = await ask(` ${insurer.name} 전산 주소(https://로 시작): `)

    let hide: string[] = []
    while (hide.length === 0) {
      const names = await ask(' 화면에 나올 이름을 모두 적어 주세요 - 고객과 본인, 쉼표로 나눔(가리는 데만 씁니다): ')
      hide = names.split(/[,，/]/).map((n) => n.trim()).filter((n) => n.length >= 2)
    }
    rl.close()

    const stem = item.screen === 'analysis' ? `${insurer.slug}-analysis` : insurer.slug
    const flowDir = resolve(baseDir, 'flows')
    mkdirSync(flowDir, { recursive: true })
    const rawPath = join(flowDir, `${stem}.recorded.js`)
    if (existsSync(rawPath)) renameSync(rawPath, join(flowDir, `${stem}.recorded.prev.js`))

    console.log('')
    console.log(' 곧 크롬 창과 작은 기록 창이 함께 열립니다. 크롬 창에서 이렇게 해 주세요.')
    STEPS[item.screen].forEach((t, i) => console.log(`   ${i + 1}) ${t}`))
    console.log('')
    const status = runCodegen(rawPath, portal)
    const code = existsSync(rawPath) ? readFileSync(rawPath, 'utf8') : ''
    if (!hasRecordedActions(code)) {
      console.error(
        status !== 0
          ? ' 기록 창을 열지 못했습니다. 이 창의 글을 사진으로 찍어 Claude에게 보내 주세요.'
          : ' 기록된 동작이 없습니다. 다시 실행해서 크롬 창에서 직접 눌러 주세요.'
      )
      return 1
    }

    const maskedPath = join(flowDir, `${stem}.masked.txt`)
    const text = [
      `[화면 기록] ${item.label === '다른 보험사 고객등록' ? `${insurer.name} 고객등록` : item.label}`,
      '이름, 입력값, 긴 숫자는 가렸습니다. 남아 있는 개인정보가 보이면 지우고 붙여 넣어 주세요.',
      `이 기록으로 workers/kb-automation/flows/${stem}.flow.json 을 만들어 주세요.`,
      '',
      maskRecording(code, { hide }).trim(),
      ''
    ].join('\n')
    // 메모장이 한글을 바로 읽도록 BOM 과 윈도우 줄바꿈을 쓴다
    writeFileSync(maskedPath, `\uFEFF${text.replace(/\r?\n/g, '\r\n')}`, 'utf8')
    console.log('')
    console.log(' 기록이 끝났습니다. 가린 글이 메모장으로 열립니다.')
    console.log(' 메모장에서 Ctrl+A, Ctrl+C 를 누른 뒤 Claude 대화창에 붙여 넣어 주세요.')
    console.log(` (원본 ${basename(rawPath)} 은 이 PC에만 있습니다. 보내지 마세요.)`)
    if (process.platform === 'win32') spawn('notepad.exe', [maskedPath], { detached: true, stdio: 'ignore' }).unref()
    return 0
  } finally {
    rl.close()
  }
}

function runCli(): number {
  let def: RegistrationInsurerDef | undefined
  let insurerConfig: ReturnType<typeof loadInsurerConfigs>[number] | undefined
  const insurerArg = takeOption('--insurer')
  if (insurerArg) {
    def = registrationInsurerDef(insurerArg) ?? registrationInsurerBySlug(insurerArg)
    if (!def) {
      console.error(`보험사 '${insurerArg}' 를 카탈로그에서 찾지 못했습니다. 예: kb손해 · 삼성손해 · 현대손해`)
      return 1
    }
    try {
      insurerConfig = loadInsurerConfigs(baseDir, process.env).find((i) => i.key === def!.key)
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e))
      return 1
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
    return 1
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

  const status = runCodegen(outPath, url)

  if (status !== 0) {
    console.error('화면 기록 창을 열지 못했습니다. workers/kb-automation 에서 `npm install` 후 다시 시도해 주세요.')
    return status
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
  return 0
}

if (argv.includes('--menu')) {
  runMenu().then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof Error ? e.message : String(e))
      process.exit(1)
    }
  )
} else {
  process.exit(runCli())
}

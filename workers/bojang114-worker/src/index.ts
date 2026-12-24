import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { describeConfig, loadConfig, loadDotEnvFile, type WorkerConfig } from './config'
import { InputValidationError, parseWorkerInput, type WorkerInput } from './inputSchema'
import { createLogger, type Logger } from './logger'
import { redactUrl } from './mask'
import { buildLookupProfiles, summarizeProfiles, type PlanLookupProfile } from './planMapper'
import { createPlaywrightDriver } from './playwrightDriver'
import {
  createRunRateLimiter,
  lookupOnce,
  timestampForFile,
  verifyLogin
} from './portalClient'
import {
  missingLoginSelectors,
  missingSearchSelectors,
  isSearchReady,
  loadSelectorConfig,
  type SelectorConfig
} from './selectorConfig'

/**
 * bojang114 자동 조회 워커 CLI.
 *
 *   --verify-login                로그인 → JWT → 한장 비교 SPA 진입 → 화면 캡처·PDF·요약 JSON (고객 조회 없음)
 *   --input <uw-class.json>       PR #1 `sj-os.underwriting-class.v1` 입력 검증 + 플랜 매핑
 *     (기본 DRY_RUN=true)         브라우저를 열지 않고 미리보기 JSON 만 out/ 에 저장
 *     (DRY_RUN=false)             실제 로그인·조회 시도(검색 셀렉터 기록 전이면 not_recorded 로 멈춤)
 *   --dry-run                     env 와 무관하게 DRY_RUN=true 로 고정
 *   --verbose                     디버그 로그
 */

export const USAGE = `bojang114 자동 조회 워커 (SJ-OS AI 설계매니저)

사용법:
  node dist/index.js --verify-login [--verbose]
      포털 로그인 확인 — 열린 Chrome 창에서 직접 로그인(또는 기록된 셀렉터로 자동 로그인)
      → POST /Common/mmlfcpjwt 로 JWT 발급 → 한장 비교 SPA 진입 → out/ 에 화면 캡처(PNG)·PDF·요약 JSON 저장.
      고객 정보 입력·보험료 조회는 하지 않습니다. 토큰은 저장·로그하지 않습니다.

  node dist/index.js --input <uw-class.json> [--dry-run] [--verbose]
      sj-os.underwriting-class.v1 JSON(선택 customer: birthDate·gender — 주민번호 뒷자리 금지)을 검증하고
      driver/comprehensive/surgery/cancer/nursing/dental + 건강체/간편(3.x.5) → 한장 비교 모드(lifefire|fire)·검색어 프로필로 매핑합니다.
      DRY_RUN=true(기본)이면 브라우저를 열지 않고 out/dryrun-preview-*.json 미리보기만 저장합니다.
      DRY_RUN=false 이면 실제 조회를 시도합니다(검색 셀렉터가 기록돼 있어야 동작).

  node dist/index.js --help
`

export interface CliArgs {
  help: boolean
  verifyLogin: boolean
  inputPath: string | null
  dryRunFlag: boolean
  verbose: boolean
}

export function parseCliArgs(argv: string[]): CliArgs {
  let help = false
  let verifyLogin = false
  let inputPath: string | null = null
  let dryRunFlag = false
  let verbose = false
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i] ?? '').trim()
    if (!a) continue
    if (a === '--help' || a === '-h') help = true
    else if (a === '--verify-login') verifyLogin = true
    else if (a === '--dry-run' || a === '--dry') dryRunFlag = true
    else if (a === '--verbose' || a === '-v') verbose = true
    else if (a === '--input' || a === '-i') {
      const next = argv[i + 1]
      if (next && !String(next).startsWith('--')) {
        inputPath = String(next).trim()
        i += 1
      }
    } else if (a.startsWith('--input=')) {
      inputPath = a.slice('--input='.length).trim() || null
    } else if (!a.startsWith('--') && !inputPath) {
      inputPath = a
    }
  }
  return { help, verifyLogin, inputPath, dryRunFlag, verbose }
}

export interface DryRunPreview {
  schema: 'sj-os.bojang114-dryrun-preview.v1'
  dryRun: true
  generatedAt: string
  portalUrl: string
  spaUrl: string
  customer: { birthDate: string | null; gender: string | null } | null
  underwriting: {
    underwritingType: string
    gradeLabel: string
    recommendedPlan: string
    simplifiedCode: string | null
    requestedPlans: string[]
    caution: string
  }
  profiles: PlanLookupProfile[]
  selectors: {
    verified: boolean
    autoLoginReady: boolean
    missingLoginSelectors: string[]
    searchReady: boolean
    missingSearchSelectors: string[]
  }
  steps: string[]
  note: string
}

export function buildDryRunPreview(
  cfg: WorkerConfig,
  input: WorkerInput,
  profiles: readonly PlanLookupProfile[],
  sel: SelectorConfig,
  now: Date = new Date()
): DryRunPreview {
  const missingLogin = missingLoginSelectors(sel)
  const missingSearch = missingSearchSelectors(sel)
  return {
    schema: 'sj-os.bojang114-dryrun-preview.v1',
    dryRun: true,
    generatedAt: now.toISOString(),
    portalUrl: redactUrl(cfg.portalUrl),
    spaUrl: sel.spa.url,
    customer: input.customer.birthDate
      ? { birthDate: input.customer.birthDate, gender: input.customer.gender }
      : null,
    underwriting: {
      underwritingType: input.uwClass.underwritingType,
      gradeLabel: input.uwClass.gradeLabel,
      recommendedPlan: input.uwClass.recommendedPlan,
      simplifiedCode: input.uwClass.simplifiedCode,
      requestedPlans: input.uwClass.requestedPlans,
      caution: input.uwClass.caution
    },
    profiles: profiles.map((p) => ({ ...p, notes: [...p.notes] })),
    selectors: {
      verified: sel.verified,
      autoLoginReady: missingLogin.length === 0,
      missingLoginSelectors: missingLogin,
      searchReady: isSearchReady(sel),
      missingSearchSelectors: missingSearch
    },
    steps: [
      `BOJANG_PORTAL_URL 열기 (${redactUrl(cfg.portalUrl)}) — 기본은 열린 Chrome 창에서 직접 로그인 대기`,
      `쿠키 세션으로 POST ${sel.jwt.path} → JWT 발급 (토큰은 메모리에만, 로그·파일 저장 안 함)`,
      `한장 비교 SPA 진입 (${sel.spa.url}, path=<lifefire|fire>, device=${sel.spa.device})`,
      `플랜별 검색어 입력·조회 (검색 셀렉터 미기록 시 not_recorded 로 멈춤 — 추측 클릭 없음)`,
      `요청 최소 간격 ${cfg.requestMinIntervalMs}ms · 재시도 최대 ${cfg.maxRetries}회 · 1회 요청 상한 ${cfg.maxRequestsPerRun}회`,
      `화면 캡처 PNG·PDF·요약 JSON 저장 → ${cfg.outDir}`
    ],
    note: 'DRY_RUN=true — 브라우저를 열지 않고 입력 검증·플랜 매핑 미리보기만 수행했습니다. 실제 조회는 .env 에서 DRY_RUN=false 로 바꾼 뒤 실행하세요.'
  }
}

export interface CliIo {
  out?: (line: string) => void
  err?: (line: string) => void
}

export interface RunCliOptions {
  /** 상대경로 기준 폴더(기본 workers/bojang114-worker) */
  baseDir?: string
  /** 테스트용 env 주입 */
  env?: Record<string, string | undefined>
  io?: CliIo
  now?: () => Date
}

function makeConsoleSink(cfg: WorkerConfig, io: CliIo, loggerRef: { current: Logger | null }): (line: string) => void {
  let logFile: string | null = null
  try {
    mkdirSync(cfg.logDir, { recursive: true })
    logFile = resolve(cfg.logDir, `bojang114-${timestampForFile(new Date()).slice(0, 8)}.log`)
  } catch {
    logFile = null
  }
  const out = io.out ?? ((line: string) => console.log(line))
  return (line: string) => {
    out(line)
    if (logFile) {
      try {
        appendFileSync(logFile, `${line}\n`, 'utf8')
      } catch {
        // 로그 파일 쓰기 실패는 무시(콘솔에는 남음)
      }
    }
  }
}

export async function runCli(argv: string[], opts: RunCliOptions = {}): Promise<number> {
  const args = parseCliArgs(argv)
  const io: CliIo = opts.io ?? {}
  const out = io.out ?? ((line: string) => console.log(line))
  const err = io.err ?? ((line: string) => console.error(line))

  if (args.help) {
    out(USAGE)
    return 0
  }
  if (!args.verifyLogin && !args.inputPath) {
    err(USAGE)
    return 1
  }
  if (args.verifyLogin && args.inputPath) {
    err('--verify-login 과 --input 은 함께 쓸 수 없습니다. 하나씩 실행하세요.')
    return 1
  }

  const baseDir = opts.baseDir ?? resolve(__dirname, '..')
  const env = opts.env ?? (process.env as Record<string, string | undefined>)
  loadDotEnvFile(resolve(baseDir, '.env'), env)
  const cfg = loadConfig(env, { baseDir, forceDryRun: args.dryRunFlag, verbose: args.verbose })
  const loggerRef: { current: Logger | null } = { current: null }
  const sink = makeConsoleSink(cfg, io, loggerRef)
  const logger = createLogger({ prefix: 'bojang114', sink, verbose: cfg.verbose })
  loggerRef.current = logger
  logger.secret(cfg.userPassword, '[비밀번호]')

  logger.info(describeConfig(cfg))

  const loaded = loadSelectorConfig(cfg)
  if (loaded.warning) logger.warn(loaded.warning)
  const sel = loaded.selectors

  try {
    if (args.verifyLogin) {
      logger.info('모드: 로그인 확인(--verify-login) — 고객 정보 입력·보험료 조회 없음')
      const missingLogin = missingLoginSelectors(sel)
      if (missingLogin.length > 0) {
        logger.info(`자동 로그인 셀렉터 미설정(${missingLogin.join(', ')}) — 열린 Chrome 창에서 직접 로그인하면 JWT 발급을 자동 감지합니다.`)
      }
      const limiter = createRunRateLimiter(cfg)
      const driver = createPlaywrightDriver(cfg, sel, logger, limiter)
      try {
        const res = await verifyLogin(cfg, sel, logger, driver, { now: opts.now })
        if (!res.ok) logger.error(`로그인 확인 실패 (단계: ${res.stage})`)
        return res.ok ? 0 : 1
      } finally {
        await driver.close()
      }
    }

    // ── --input: 입력 검증 + 매핑 ──────────────────────────────────────────
    const inputPath = isAbsolute(args.inputPath as string)
      ? (args.inputPath as string)
      : resolve(process.cwd(), args.inputPath as string)
    if (!existsSync(inputPath)) {
      logger.error(`입력 파일을 찾을 수 없습니다: ${inputPath}`)
      return 1
    }
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(inputPath, 'utf8'))
    } catch (e) {
      logger.error(`입력 JSON 을 읽지 못했습니다: ${e instanceof Error ? e.message : String(e)}`)
      return 1
    }

    let input: WorkerInput
    try {
      input = parseWorkerInput(raw, { requireCustomer: !cfg.dryRun, today: opts.now?.() })
    } catch (e) {
      if (e instanceof InputValidationError) {
        logger.error(e.message)
        return 1
      }
      throw e
    }

    const profiles = buildLookupProfiles({
      underwritingType: input.uwClass.underwritingType,
      gradeLabel: input.uwClass.gradeLabel,
      recommendedPlan: input.uwClass.recommendedPlan,
      simplifiedCode: input.uwClass.simplifiedCode,
      requestedPlans: input.uwClass.requestedPlans
    })

    if (cfg.dryRun) {
      logger.info('모드: DRY_RUN=true — 브라우저를 열지 않고 입력 검증·플랜 매핑 미리보기만 저장합니다.')
      if (!input.customer.birthDate || !input.customer.gender) {
        logger.warn('customer.birthDate·gender 가 비어 있습니다 — 실제 조회(DRY_RUN=false)에서는 둘 다 필요합니다(주민번호 뒷자리는 받지 않음).')
      }
      const preview = buildDryRunPreview(cfg, input, profiles, sel, opts.now?.() ?? new Date())
      mkdirSync(cfg.outDir, { recursive: true })
      const previewPath = resolve(cfg.outDir, `dryrun-preview-${timestampForFile(opts.now?.() ?? new Date())}.json`)
      writeFileSync(previewPath, JSON.stringify(preview, null, 2), 'utf8')
      logger.info(`입력 검증 통과 — ${input.uwClass.gradeLabel} · 요청 플랜: ${input.uwClass.requestedPlans.join(', ')}`)
      for (const line of summarizeProfiles(profiles)) logger.info(`프로필 ${line}`)
      logger.info(`미리보기 저장: ${previewPath}`)
      return 0
    }

    // ── 실제 조회 (DRY_RUN=false) ─────────────────────────────────────────
    logger.info('모드: DRY_RUN=false — 실제 로그인·조회를 시도합니다.')
    for (const line of summarizeProfiles(profiles)) logger.info(`프로필 ${line}`)
    const limiter = createRunRateLimiter(cfg)
    const driver = createPlaywrightDriver(cfg, sel, logger, limiter)
    try {
      const res = await lookupOnce(cfg, sel, input, profiles, logger, driver, { now: opts.now })
      if (res.reason === 'ADAPTER_NOT_RECORDED') {
        logger.warn('검색 셀렉터가 기록되기 전이라 실제 보험료 조회는 수행하지 않았습니다(not_recorded). npm run record 로 1회 기록하세요.')
        return 2
      }
      return res.ok ? 0 : 1
    } finally {
      await driver.close()
    }
  } catch (e) {
    logger.error(`예기치 않은 오류: ${e instanceof Error ? e.message : String(e)}`)
    return 1
  }
}

// CJS 빌드(dist/index.js)에서 직접 실행될 때만 CLI 진입 — 테스트 번들(ESM)에서는 module 이 없으므로 안전하게 건넌다.
const isDirectRun =
  typeof require !== 'undefined' &&
  typeof module !== 'undefined' &&
  typeof module === 'object' &&
  module !== null &&
  (require as NodeRequire).main === module

if (isDirectRun) {
  runCli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (e) => {
      console.error(e)
      process.exitCode = 1
    }
  )
}

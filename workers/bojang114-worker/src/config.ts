import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

/**
 * bojang114 자동 조회 워커 환경설정 — env 로드 + 안전 기본값.
 *
 * ⚠ 절대 원칙
 *  - DRY_RUN 기본값은 **항상 true**. 명시적으로 'false' 로 적었을 때만 실제 조회 단계로 넘어간다.
 *  - 비밀번호·JWT·고객 생년월일/성별은 이 파일에서 로그로 나가지 않는다.
 *  - 기본 포털은 https://samsung.bojang114.com (오마이매니저 계열 동일 플랫폼).
 *    BOJANG_PORTAL_URL 로 https://ga.ohmymanager.com 등 다른 오마이매니저 계열 주소로 교체할 수 있다.
 */

/** 기본 포털 주소 (세종님 앱 사이드바 '한장보험료 비교' 외부링크와 동일 계열). */
export const DEFAULT_PORTAL_URL = 'https://samsung.bojang114.com'

/** JWT 발급 후 진입하는 한장 보험료 비교 웹 SPA 주소 (2026-12 조사 기준 — 실제 응답으로 확인 필요). */
export const DEFAULT_SPA_URL = 'https://mmlfcp3.ohmymanager.com/index.html'

/** 쿠키 세션으로 JWT 를 발급받는 경로 (조사 기준 — 실제 화면 기록으로 확인 필요). */
export const DEFAULT_JWT_PATH = '/Common/mmlfcpjwt'

/** SPA 한장 비교 기본 모드 (생명+손해 통합). 손해보험만 비교할 때는 'fire'. */
export const DEFAULT_SPA_PATH = 'lifefire'

/** SPA 기기 구분 값(조사 기준). */
export const DEFAULT_SPA_DEVICE = 'WEB'

/** 요청 사이 최소 간격 기본값(ms) — 과도한 요청 방지. */
export const DEFAULT_REQUEST_MIN_INTERVAL_MS = 2000
/** 최소 간격 하한(ms) — env 로 이보다 작게 적어도 이 값 아래로는 내려가지 않는다. */
export const MIN_REQUEST_MIN_INTERVAL_MS = 300
/** 재시도 상한 기본값(최초 시도 후 추가 재시도 횟수). */
export const DEFAULT_MAX_RETRIES = 2
/** 재시도 상한 절대값 — env 로 더 크게 적어도 이 값을 넘지 않는다. */
export const MAX_RETRIES_CAP = 5
/** 한 번 실행에서 보낼 수 있는 최대 요청 수(로그인 확인 + JWT + 검색 포함). */
export const DEFAULT_MAX_REQUESTS_PER_RUN = 12

export interface WorkerConfig {
  /** 포털 기본 주소 (BOJANG_PORTAL_URL) */
  portalUrl: string
  /** 한장 보험료 비교 SPA 주소 (BOJANG_SPA_URL) */
  spaUrl: string
  /** 로그인 화면 경로 — 비어 있으면 portalUrl 그대로 연다 */
  loginPath: string
  /** JWT 발급 경로 (BOJANG_JWT_PATH, 기본 /Common/mmlfcpjwt) */
  jwtPath: string
  /** 포털 로그인 아이디 (BOJANG_USER_ID) */
  userId: string
  /** 포털 로그인 비밀번호 (BOJANG_USER_PW) — 로그·파일·커밋에 절대 남기지 않는다 */
  userPassword: string
  /** 안전 스위치 — 기본 true. true 면 브라우저를 열지 않고 입력 검증·매핑 미리보기만 한다. */
  dryRun: boolean
  /**
   * true(기본): 열린 Chrome 창에서 사람이 직접 로그인한 뒤 JWT 발급을 감지한다(수동 로그인 대기).
   * false: .env 아이디/비밀번호 + 기록된 로그인 셀렉터로 자동 로그인을 시도한다.
   */
  manualLogin: boolean
  /** 요청 사이 최소 간격(ms, REQUEST_MIN_INTERVAL_MS) */
  requestMinIntervalMs: number
  /** 재시도 상한(MAX_RETRIES) */
  maxRetries: number
  /** 재시도 대기(ms, RETRY_DELAY_MS) */
  retryDelayMs: number
  /** 단일 HTTP 요청 타임아웃(ms, BOJANG_TIMEOUT_MS) */
  requestTimeoutMs: number
  /** 로그인 후 JWT 발급을 기다리는 최대 시간(ms, BOJANG_LOGIN_WAIT_MS) */
  loginWaitMs: number
  /** JWT 발급 확인 주기(ms, BOJANG_LOGIN_POLL_MS) */
  loginPollMs: number
  /** 1회 실행 최대 요청 수(MAX_REQUESTS_PER_RUN) */
  maxRequestsPerRun: number
  /** Chrome 창 숨김 여부(BOJANG_HEADLESS, 기본 false — 화면이 보여야 로그인·확인에 안전) */
  headless: boolean
  /** 브라우저 채널(BOJANG_BROWSER_CHANNEL, 기본 chrome) */
  browserChannel: string
  /** 화면 캡처·PDF·결과 JSON 저장 폴더 (OUTPUT_DIR, 기본 ./out) */
  outDir: string
  /** 로그 폴더 (BOJANG_LOG_DIR, 기본 ./logs) */
  logDir: string
  /** Chrome 로그인 세션 유지 폴더 (BOJANG_CHROME_PROFILE_DIR, 기본 ./.chrome-profile) */
  profileDir: string
  /** 기록된 셀렉터 파일 경로 (BOJANG_SELECTORS_PATH, 기본 ./bojang-selectors.json) */
  selectorsPath: string
  /** 디버그 로그 출력 */
  verbose: boolean
}

export interface LoadConfigOptions {
  /** 상대경로를 풀 기준 폴더. 기본은 workers/bojang114-worker 루트. */
  baseDir?: string
  /** CLI --dry-run 이 있으면 env 와 무관하게 DRY_RUN=true 로 고정 */
  forceDryRun?: boolean
  /** CLI --verbose */
  verbose?: boolean
}

/** `.env` 파일 내용 → key/value. 주석(#)·빈 줄 무시, 따옴표 제거. */
export function parseDotEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rawLine of String(content ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    if (key) out[key] = value
  }
  return out
}

/** `.env` 를 env 에 채운다(이미 있는 환경변수는 덮어쓰지 않음). 파일이 없으면 조용히 넘어간다. */
export function loadDotEnvFile(envPath: string, env: Record<string, string | undefined> = process.env): boolean {
  if (!existsSync(envPath)) return false
  const parsed = parseDotEnv(readFileSync(envPath, 'utf8'))
  for (const [k, v] of Object.entries(parsed)) {
    if (env[k] === undefined || env[k] === '') env[k] = v
  }
  return true
}

/**
 * DRY_RUN 해석 — 안전 기본값 true.
 * 'false' / '0' / 'no' / 'off' (대소문자·공백 무시) 일 때만 false. 그 외(미설정 포함)는 전부 true.
 */
export function parseDryRun(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw
  const v = String(raw ?? '').trim().toLowerCase()
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false
  return true
}

function parseBool(raw: unknown, fallback: boolean): boolean {
  const v = String(raw ?? '').trim().toLowerCase()
  if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false
  return fallback
}

function parsePositiveInt(raw: unknown, fallback: number): number {
  const n = Number(String(raw ?? '').trim())
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

function parseNonNegativeInt(raw: unknown, fallback: number): number {
  const s = String(raw ?? '').trim()
  if (!s) return fallback
  const n = Number(s)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback
}

function resolveFrom(baseDir: string, p: string, fallback: string): string {
  const raw = String(p ?? '').trim() || fallback
  return isAbsolute(raw) ? raw : resolve(baseDir, raw)
}

/** 워커 패키지 루트 (dist/config.js → workers/bojang114-worker). */
export function defaultBaseDir(): string {
  return resolve(__dirname, '..')
}

function normalizeUrl(raw: unknown, fallback: string): string {
  const s = String(raw ?? '').trim() || fallback
  try {
    const u = new URL(s)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return fallback
    if (u.pathname === '/' && !u.search && !u.hash) return u.origin
    return u.toString()
  } catch {
    return fallback
  }
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  opts: LoadConfigOptions = {}
): WorkerConfig {
  const baseDir = opts.baseDir ?? defaultBaseDir()
  const dryRun = opts.forceDryRun === true ? true : parseDryRun(env.DRY_RUN)
  const rawInterval = parsePositiveInt(env.REQUEST_MIN_INTERVAL_MS, DEFAULT_REQUEST_MIN_INTERVAL_MS)
  const rawRetries = parseNonNegativeInt(env.MAX_RETRIES, DEFAULT_MAX_RETRIES)
  return {
    portalUrl: normalizeUrl(env.BOJANG_PORTAL_URL, DEFAULT_PORTAL_URL),
    spaUrl: normalizeUrl(env.BOJANG_SPA_URL, DEFAULT_SPA_URL),
    loginPath: String(env.BOJANG_LOGIN_PATH ?? '').trim(),
    jwtPath: String(env.BOJANG_JWT_PATH ?? '').trim() || DEFAULT_JWT_PATH,
    userId: String(env.BOJANG_USER_ID ?? '').trim(),
    userPassword: String(env.BOJANG_USER_PW ?? ''),
    dryRun,
    manualLogin: parseBool(env.BOJANG_MANUAL_LOGIN, true),
    requestMinIntervalMs: Math.max(MIN_REQUEST_MIN_INTERVAL_MS, rawInterval),
    maxRetries: Math.min(MAX_RETRIES_CAP, Math.max(0, rawRetries)),
    retryDelayMs: parsePositiveInt(env.RETRY_DELAY_MS, 1500),
    requestTimeoutMs: parsePositiveInt(env.BOJANG_TIMEOUT_MS, 30000),
    loginWaitMs: parsePositiveInt(env.BOJANG_LOGIN_WAIT_MS, 120000),
    loginPollMs: parsePositiveInt(env.BOJANG_LOGIN_POLL_MS, 3000),
    maxRequestsPerRun: parsePositiveInt(env.MAX_REQUESTS_PER_RUN, DEFAULT_MAX_REQUESTS_PER_RUN),
    headless: parseBool(env.BOJANG_HEADLESS, false),
    browserChannel: String(env.BOJANG_BROWSER_CHANNEL ?? '').trim() || 'chrome',
    outDir: resolveFrom(baseDir, env.OUTPUT_DIR ?? '', './out'),
    logDir: resolveFrom(baseDir, env.BOJANG_LOG_DIR ?? '', './logs'),
    profileDir: resolveFrom(baseDir, env.BOJANG_CHROME_PROFILE_DIR ?? '', './.chrome-profile'),
    selectorsPath: resolveFrom(baseDir, env.BOJANG_SELECTORS_PATH ?? '', './bojang-selectors.json'),
    verbose: opts.verbose === true || parseBool(env.BOJANG_VERBOSE, false)
  }
}

/** 로그에 안전하게 보여 줄 설정 요약 (비밀값 없음). */
export function describeConfig(cfg: WorkerConfig): string {
  return [
    `DRY_RUN=${cfg.dryRun ? 'true (브라우저·조회 안 함 — 입력 검증·매핑만)' : 'false (실제 로그인·조회!)'}`,
    `포털=${cfg.portalUrl}`,
    `SPA=${cfg.spaUrl}`,
    `JWT경로=${cfg.jwtPath}`,
    `로그인방식=${cfg.manualLogin ? '수동 로그인 대기(기본)' : '자동 로그인 시도'}`,
    `계정ID=${cfg.userId ? '설정됨' : '미설정'}`,
    `계정비밀번호보유=${cfg.userPassword ? '설정됨(마스킹)' : '미설정'}`,
    `간격=${cfg.requestMinIntervalMs}ms`,
    `재시도=${cfg.maxRetries}회`,
    `1회최대요청=${cfg.maxRequestsPerRun}`,
    `browser=${cfg.browserChannel}${cfg.headless ? ' (headless)' : ''}`,
    `out=${cfg.outDir}`
  ].join(' · ')
}

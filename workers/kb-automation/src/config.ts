import { existsSync, readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, isAbsolute, resolve } from 'node:path'
import {
  describeInsurer,
  loadInsurerConfigs,
  type InsurerRuntimeConfig
} from './insurerConfig'
import {
  AUTO_REGISTER_DEFAULT_BACKOFF_SEC,
  AUTO_REGISTER_DEFAULT_MAX_WAIT_MIN,
  AUTO_REGISTER_STATE_FILE,
  parseAutoRegisterBackoffSec
} from './autoRegister'
import { FAX_ATTEMPT_STATE_FILE } from './faxAttempts'
import {
  ENFAX_OTP_DEFAULT_POLL_MS,
  ENFAX_OTP_POLL_MS_ENV_KEY,
  ENFAX_OTP_RELAY_ENV_KEY
} from '../../../src/shared/insurance/enfaxOtpRelay'

/**
 * 워커 환경설정 — env 로드 + 안전 기본값.
 *
 * ⚠ 절대 원칙
 *  - DRY_RUN 기본값은 **항상 true**. 명시적으로 'false' 로 적었을 때만 실제 제출/팩스가 나간다.
 *  - 비밀번호·OTP·주민번호는 이 파일에서 로그로 나가지 않는다.
 */

/** SJ-OS 공개 Supabase 프로젝트 (앱 src/renderer/src/services/commercial/supabaseClient.ts 와 동일 — 공개 anon key). */
export const DEFAULT_SUPABASE_URL = 'https://kmjnluubjgyxkppxxjel.supabase.co'
export const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imttam5sdXViamd5eGtwcHh4amVsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMxNzQ1MjMsImV4cCI6MjA5ODc1MDUyM30.7bCGFTRIx-GwZg7h4V015O1QZnKGKXumeFgqEcvbHPw'

/** 팩스 발송 방식 — 기본은 'none'(발송 안 함). */
export type FaxMode = 'none' | 'enfax' | 'solapi'

/** 엔팩스에 등록된 기본 발신번호 (발신번호를 비워 두면 이 번호로 나간다). */
export const DEFAULT_ENFAX_SENDER_NUMBER = '031-601-8448'
export const DEFAULT_ENFAX_CHROME_PROFILE_DIR = './.chrome-profile-enfax'

/** 엔팩스(EnFax) 웹 발송 설정 — 비밀번호는 로그에 절대 남기지 않는다. */
export interface EnfaxConfig {
  loginId: string
  loginPassword: string
  /** 비어 있으면 기본 031-601-8448 */
  senderNumber: string
  /** 엔팩스 전용 영구 크롬 세션 폴더 (KB 프로필과 분리) */
  chromeProfileDir: string
  /** true(기본)이면 [팩스보내기]를 자동으로 누르지 않고 사람이 화면에서 확인 후 직접 누른다. */
  confirmBeforeSend: boolean
}

/** 엔팩스 보안로그인 인증번호 문자 릴레이 설정 — 기본 ON(오지 않으면 예전처럼 사람이 직접 입력). */
export interface EnfaxOtpRelayConfig {
  enabled: boolean
  /** 인증번호를 꺼내 보는 간격(밀리초) — 기본 2000 */
  pollMs: number
}

export interface WorkerConfig {
  /** 팩스 발송 모드 (KB_FAX_MODE, 기본 none) */
  faxMode: FaxMode
  /** 엔팩스 웹 발송 설정 (KB_FAX_MODE=enfax 일 때 사용) */
  enfax: EnfaxConfig
  /** 엔팩스 OTP 릴레이(보안로그인 인증번호 자동 입력) */
  enfaxOtpRelay: EnfaxOtpRelayConfig
  /** 막힌 화면을 AI 에게 물어볼지 (WORKER_AI_HELPER, 기본 true) */
  aiHelper: boolean
  supabaseUrl: string
  supabaseAnonKey: string
  /** SJ-OS 로그인 휴대폰 번호 — 본인 직원 계정(각자 자기 계정으로 자기 요청·자기 OTP 만 처리). */
  staffPhone: string
  /** 이메일 계정이 따로 있을 때만 사용 (staffPhone 이 있으면 무시). */
  staffEmail: string
  staffPassword: string
  /** 안전 스위치 — 기본 true. true 면 실제 제출/팩스/상태변경을 절대 하지 않는다. */
  dryRun: boolean
  /** CLI --register-only (또는 flow 의 registerOnly: true) — 팩스 승인 뒤 고객등록만 하는 실행 */
  registerOnly: boolean
  /**
   * 동의서 팩스 접수(승인 대기) 뒤 사람 버튼 없이 고객등록(registerOnly)까지 자동으로 이어서 시도할지
   * (KB_AUTO_REGISTER_AFTER_FAX, 기본 true · 'false' 를 명시하면 예전처럼 [KB 승인됨 · 고객등록 진행] 수동 대기).
   */
  autoRegisterAfterFax: boolean
  /** 자동 고객등록 최대 대기(분) — 동의서 팩스 접수 시각부터 (KB_AUTO_REGISTER_MAX_WAIT_MIN, 기본 120) */
  autoRegisterMaxWaitMin: number
  /** 자동 고객등록 재시도 간격(초) — 첫 시도(팩스 뒤 10분)부터 차례로 (KB_AUTO_REGISTER_BACKOFF_SEC, 기본 600,300,600,600,1200,1800,3600) */
  autoRegisterBackoffSec: number[]
  /** 자동 고객등록 재시도 상태 파일 경로 (KB_AUTO_REGISTER_STATE_PATH, 기본 ./.kb-auto-register-state.json · gitignore) */
  autoRegisterStatePath: string
  /** 동의서 팩스 '보내는 중' 기록 파일 — 재시작 뒤 같은 팩스를 또 보내지 않기 위한 기록 (기본 ./.kb-fax-attempts.json · gitignore) */
  faxAttemptStatePath: string
  /**
   * 최종 [등록/제출] 직전에 사람 확인 게이트를 거칠지 (REGISTER_CONFIRM_BEFORE_SUBMIT, 기본 true).
   * true 면 고객정보를 다 채운 뒤 '확인 후 Enter (취소: Ctrl+C)' 를 보여 주고 Enter 를 눌렀을 때만 제출한다.
   */
  registerConfirmBeforeSubmit: boolean
  /** 두 대로 번갈아 쓸 때 화면·서버에 보일 이 PC 이름 (WORKER_NAME, 없으면 윈도우 컴퓨터 이름) */
  workerName: string
  pollIntervalMs: number
  otpTimeoutMs: number
  otpPollMs: number
  downloadDir: string
  outDir: string
  logDir: string
  flowPath: string
  /** KB 보장분석 화면 순서 파일 (KB_ANALYSIS_FLOW_PATH, 기본 ./flows/kb-analysis.flow.json) — 없으면 보장분석 자동 받기가 꺼진다 */
  analysisFlowPath: string
  profileDir: string
  /** 별도 프로그램(오즈 리포트 뷰어)에 뜬 동의서를 자동으로 PDF 저장할지 (KB_AUTO_SAVE_PDF, 기본 true) */
  autoSavePdf: boolean
  browserChannel: string
  headless: boolean
  loginId: string
  loginPassword: string
  /** KB 로그인 화면의 생년월일 칸 값 (선택 — kb-flow.json 에 login.birth 가 있을 때만 사용). */
  loginBirth: string
  /** 고객 서명(인) PNG 경로 (선택). 없으면 빈 칸 + 경고. */
  /** 13슬롯 텍스트용 나눔고딕 폰트 경로 */
  fontPath: string
  /**
   * 이 PC가 돌릴 보험사 목록(insurers.config.json 또는 KB legacy 자동 합성).
   * 실제 처리 대상은 enabled: true 인 항목뿐이다.
   */
  insurers: InsurerRuntimeConfig[]
}

export interface LoadConfigOptions {
  /** 상대경로를 풀 기준 폴더. 기본은 workers/kb-automation 루트. */
  baseDir?: string
  /** CLI --dry-run 이 있으면 env 와 무관하게 DRY_RUN=true 로 고정 */
  forceDryRun?: boolean
  /** CLI --register-only 이면 이번 실행은 팩스 승인 후 고객등록(registerOnly) 요청만 처리한다 */
  registerOnly?: boolean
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

/** `.env` 를 process.env 에 채운다(이미 있는 환경변수는 덮어쓰지 않음). 파일이 없으면 조용히 넘어간다. */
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

/**
 * KB_FAX_MODE 해석 — 기본 'none'.
 * 'enfax' / 'solapi' 만 그 모드로 인식하고, 그 밖의 값(오타·미설정 포함)은 모두 'none'(발송 안 함).
 */
export function parseFaxMode(raw: unknown): FaxMode {
  const v = String(raw ?? '').trim().toLowerCase()
  if (v === 'enfax') return 'enfax'
  if (v === 'solapi') return 'solapi'
  return 'none'
}

function parsePositiveInt(raw: unknown, fallback: number): number {
  const n = Number(String(raw ?? '').trim())
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

function parseBool(raw: unknown, fallback: boolean): boolean {
  const v = String(raw ?? '').trim().toLowerCase()
  if (v === 'true' || v === '1' || v === 'yes' || v === 'on') return true
  if (v === 'false' || v === '0' || v === 'no' || v === 'off') return false
  return fallback
}

function resolveFrom(baseDir: string, p: string, fallback: string): string {
  const raw = String(p ?? '').trim() || fallback
  return isAbsolute(raw) ? raw : resolve(baseDir, raw)
}

/** 워커 패키지 루트 (dist/config.js → workers/kb-automation). */
export function defaultBaseDir(): string {
  return resolve(__dirname, '..')
}

/** PC 이름 정리 — 줄바꿈·제어문자 제거, 30자까지. */
export function parseWorkerName(raw: string | undefined, fallback: string): string {
  const clean = (v: string): string => v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30)
  return clean(String(raw ?? '')) || clean(fallback) || '이름 없는 PC'
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  opts: LoadConfigOptions = {}
): WorkerConfig {
  const baseDir = opts.baseDir ?? defaultBaseDir()
  const dryRun = opts.forceDryRun === true ? true : parseDryRun(env.DRY_RUN)
  const repoRoot = resolve(baseDir, '..', '..')
  const insurers = loadInsurerConfigs(baseDir, env)
  const faxMode = parseFaxMode(env.KB_FAX_MODE)
  const enfaxSenderNumber = String(env.ENFAX_SENDER_NUMBER ?? '').trim() || DEFAULT_ENFAX_SENDER_NUMBER
  return {
    supabaseUrl: String(env.SJ_SUPABASE_URL ?? '').trim() || DEFAULT_SUPABASE_URL,
    supabaseAnonKey: String(env.SJ_SUPABASE_ANON_KEY ?? '').trim() || DEFAULT_SUPABASE_ANON_KEY,
    staffPhone: String(env.SJ_STAFF_PHONE ?? '').trim(),
    staffEmail: String(env.SJ_STAFF_EMAIL ?? '').trim(),
    staffPassword: String(env.SJ_STAFF_PASSWORD ?? ''),
    dryRun,
    registerOnly: opts.registerOnly === true || parseBool(env.KB_REGISTER_ONLY, false),
    // 기본 true — 동의서 팩스 접수 뒤 자동으로 고객등록(registerOnly)까지 이어서 시도한다(원패스).
    autoRegisterAfterFax: parseBool(env.KB_AUTO_REGISTER_AFTER_FAX, true),
    autoRegisterMaxWaitMin: parsePositiveInt(env.KB_AUTO_REGISTER_MAX_WAIT_MIN, AUTO_REGISTER_DEFAULT_MAX_WAIT_MIN),
    autoRegisterBackoffSec: parseAutoRegisterBackoffSec(env.KB_AUTO_REGISTER_BACKOFF_SEC),
    autoRegisterStatePath: resolveFrom(baseDir, env.KB_AUTO_REGISTER_STATE_PATH ?? '', `./${AUTO_REGISTER_STATE_FILE}`),
    faxAttemptStatePath: resolveFrom(baseDir, '', `./${FAX_ATTEMPT_STATE_FILE}`),
    // 기본 true — 제출 직전에 사람이 KB 화면을 보고 Enter 로 확인한다.
    registerConfirmBeforeSubmit: parseBool(env.REGISTER_CONFIRM_BEFORE_SUBMIT, true),
    workerName: parseWorkerName(env.WORKER_NAME, hostname()),
    pollIntervalMs: parsePositiveInt(env.POLL_INTERVAL_MS, 15000),
    otpTimeoutMs: parsePositiveInt(env.OTP_TIMEOUT_MS, 180000),
    otpPollMs: parsePositiveInt(env.OTP_POLL_MS, 2000),
    downloadDir: resolveFrom(baseDir, env.KB_DOWNLOAD_DIR ?? '', './downloads'),
    outDir: resolveFrom(baseDir, env.KB_OUT_DIR ?? '', './out'),
    logDir: resolveFrom(baseDir, env.KB_LOG_DIR ?? '', './logs'),
    flowPath: resolveFrom(baseDir, env.KB_FLOW_PATH ?? '', './kb-flow.json'),
    analysisFlowPath: resolveFrom(baseDir, env.KB_ANALYSIS_FLOW_PATH ?? '', './flows/kb-analysis.flow.json'),
    profileDir: resolveFrom(baseDir, env.KB_CHROME_PROFILE_DIR ?? '', './.chrome-profile'),
    autoSavePdf: parseBool(env.KB_AUTO_SAVE_PDF, true),
    browserChannel: String(env.KB_BROWSER_CHANNEL ?? '').trim() || 'chrome',
    headless: parseBool(env.KB_HEADLESS, false),
    loginId: String(env.KB_LOGIN_ID ?? '').trim(),
    loginPassword: String(env.KB_LOGIN_PASSWORD ?? ''),
    loginBirth: String(env.KB_LOGIN_BIRTH ?? '').trim(),
    faxMode,
    enfax: {
      loginId: String(env.ENFAX_LOGIN_ID ?? '').trim(),
      loginPassword: String(env.ENFAX_LOGIN_PASSWORD ?? ''),
      senderNumber: enfaxSenderNumber,
      chromeProfileDir: resolveFrom(baseDir, env.ENFAX_CHROME_PROFILE_DIR ?? '', DEFAULT_ENFAX_CHROME_PROFILE_DIR),
      // 기본 true — [팩스보내기]는 사람이 화면에서 확인 후 직접 누른다.
      confirmBeforeSend: parseBool(env.ENFAX_CONFIRM_BEFORE_SEND, true)
    },
    // 기본 true — 보안로그인 인증번호가 폰 문자로 오면 워커가 열린 창에 자동 입력한다(안 오면 수동 그대로).
    enfaxOtpRelay: {
      enabled: parseBool(env[ENFAX_OTP_RELAY_ENV_KEY], true),
      pollMs: parsePositiveInt(env[ENFAX_OTP_POLL_MS_ENV_KEY], ENFAX_OTP_DEFAULT_POLL_MS)
    },
    // 기본 true — 정해진 순서로 풀리지 않는 화면에서만 AI 에게 묻는다(글자와 단추 이름만, 개인정보는 가림).
    aiHelper: parseBool(env.WORKER_AI_HELPER, true),
    fontPath: resolve(repoRoot, 'src/renderer/src/assets/fonts/NanumGothic-Regular.ttf'),
    insurers
  }
}

/** 로그에 안전하게 보여 줄 설정 요약 (비밀값 없음). */
export function describeConfig(cfg: WorkerConfig): string {
  const enfax = cfg.enfax
  const firstCheckSec = cfg.autoRegisterBackoffSec?.[0] ?? AUTO_REGISTER_DEFAULT_BACKOFF_SEC[0]
  const firstCheckLabel = firstCheckSec === 0 ? '즉시(0초)' : firstCheckSec % 60 === 0 ? `팩스 ${firstCheckSec / 60}분 뒤` : `${firstCheckSec}초`
  const enfaxSummary =
    cfg.faxMode === 'enfax'
      ? [
          `엔팩스ID=${enfax.loginId ? '설정됨' : '미설정'}`,
          `엔팩스비밀번호=${enfax.loginPassword ? '설정됨(마스킹)' : '미설정'}`,
          `엔팩스발신번호=${enfax.senderNumber}`,
          `엔팩스발송확인=${enfax.confirmBeforeSend ? '사람 확인 후 직접 클릭(기본)' : '자동 클릭'}`,
          `엔팩스OTP릴레이=${
            cfg.enfaxOtpRelay.enabled
              ? `ON (${Math.round(cfg.enfaxOtpRelay.pollMs / 1000) || 2}초 간격 · 인증번호 문자가 오면 자동 입력)`
              : 'OFF (사람이 직접 입력)'
          }`,
          `AI화면도우미=${cfg.aiHelper ? 'ON (막힌 화면에서만)' : 'OFF'}`
        ]
      : []
  return [
    `DRY_RUN=${cfg.dryRun ? 'true (제출·팩스·상태변경 안 함)' : 'false (실제 실행!)'}`,
    `고객등록전용(registerOnly)=${cfg.registerOnly ? 'ON (동의서 PDF·팩스 생략)' : 'OFF'}`,
    `팩스후자동고객등록=${cfg.autoRegisterAfterFax ? `ON (첫 확인 ${firstCheckLabel} · 최대 ${cfg.autoRegisterMaxWaitMin}분 · 재시도 간격 ${(cfg.autoRegisterBackoffSec ?? [...AUTO_REGISTER_DEFAULT_BACKOFF_SEC]).join('/')}초)` : 'OFF (사람 [KB 승인됨 · 고객등록 진행] 대기)'}`,
    `제출전확인=${cfg.registerConfirmBeforeSubmit ? '사람 확인 후 Enter (기본)' : '확인 없이 자동 제출'}${cfg.autoRegisterAfterFax ? ' · 팩스후자동고객등록 시도는 사람 확인 없이 제출' : ''}`,
    `PC이름=${cfg.workerName}`,
    `poll=${cfg.pollIntervalMs}ms`,
    `flow=${cfg.flowPath}`,
    `download=${cfg.downloadDir}`,
    `동의서자동저장=${cfg.autoSavePdf ? 'ON' : 'OFF'}`,
    `browser=${cfg.browserChannel}${cfg.headless ? ' (headless)' : ''}`,
    `팩스모드=${cfg.faxMode}`,
    ...enfaxSummary,
    `KB계정ID=${cfg.loginId ? '설정됨' : '미설정'}`,
    `KB인증정보=${cfg.loginPassword ? '설정됨' : '미설정'}`,
    `KB생년월일=${cfg.loginBirth ? '설정됨' : '미설정'}`,
    `SJ계정=${cfg.staffPhone ? '설정됨(휴대폰)' : cfg.staffEmail ? '설정됨(이메일)' : '미설정'}`,
    `SJ인증정보=${cfg.staffPassword ? '설정됨' : '미설정'}`,
    ...(cfg.insurers ?? []).map((i) => `보험사 ${describeInsurer(i)}`)
  ].join(' · ')
}

// dirname 은 CJS 빌드(dist/config.js)와 ESM 번들 모두에서 동작하도록 node:path 를 그대로 쓴다.
void dirname

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { faxSignatureMark } from '../../../src/shared/insurance/registrationFaxNote'

/**
 * 동의서 팩스 접수 → (KB 승인 대기) → 고객등록 원패스 자동화 스케줄러.
 *
 * 흐름:
 *   ① 동의서 팩스 접수(consent_faxed_at) 성공 → 그 요청을 자동 고객등록 대상으로 잡는다(첫 시도는 팩스 접수 직후 즉시 · 0초).
 *   ② 확인 시각이 되면 승인 대기(faxed) 요청을 registerOnly 흐름(동의서 PDF·팩스 생략)으로 고객등록 시도한다
 *      — consent_faxed_at 이 있는 요청은 팩스를 절대 다시 보내지 않는다.
 *   ③ 아직 KB 승인이 안 됐으면(승인 대기 문구·오류) 실패로 닫지 않고 백오프(90초 → 2분 → 5분 → 10분 …)로 다시 본다.
 *   ④ 최대 대기(KB_AUTO_REGISTER_MAX_WAIT_MIN, 기본 120분)가 지나거나 되돌릴 수 없는 오류면 중단하고,
 *      상태는 'requested' 그대로 둔 채 메모로 수동 재시도([KB 승인됨 · 고객등록 진행])를 안내한다.
 *   ⑤ 사용자가 SJ 앱에서 [KB 승인됨 · 고객등록 진행] 을 누르면(register_requested_at) 백오프를 건너뛰고 즉시 시도한다.
 *
 * 재시도 상태는 workers/kb-automation/.kb-auto-register-state.json (gitignore) 에 저장해
 * 워커를 껐다 켜도 이어서 센다. 상태 파일이 없거나 깨졌어도 consent_faxed_at 시각으로
 * 첫 확인·최대 대기를 다시 계산한다(DB 마이그레이션 없음 — 새 SQL 없음).
 */

/** 첫 시도(팩스 접수 직후 즉시 = 0초) → 승인 대기면 재시도 간격(초): 90초 · 2분 · 5분 · 10분 · 20분 · 30분 · 60분(이후 60분 유지). */
export const AUTO_REGISTER_DEFAULT_BACKOFF_SEC = [0, 90, 120, 300, 600, 1200, 1800, 3600] as const
/** 최대 대기 기본값(분) — 동의서 팩스 접수 시각부터. */
export const AUTO_REGISTER_DEFAULT_MAX_WAIT_MIN = 120

/** 자동 고객등록 재시도 상태 파일 이름 (workers/kb-automation 기준 · .gitignore). */
export const AUTO_REGISTER_STATE_FILE = '.kb-auto-register-state.json'

/**
 * KB(보험사) 동의 승인이 아직 안 됐다는 뜻으로 볼 안내 문구 패턴.
 * 포털 알림창(dialog)·오류 메시지·화면 문구에 이 표현이 있으면 실패가 아니라 '승인 대기'로 분류한다.
 *  · "승인 대기 중입니다" · "승인 후 고객등록이 가능합니다" · "아직 승인되지 않았습니다" · "미승인" 등
 */
export const KB_CONSENT_PENDING_PATTERNS: RegExp[] = [
  /승인\s*(?:을|를)?\s*기다/,
  /승인\s*대기/,
  /승인\s*(?:이|가)?\s*(?:아직|되지|안\s*된|안\s*되|전)/,
  /미\s*승인/,
  /승인\s*(?:완료|처리)\s*(?:후|뒤|전)/,
  /동의서?\s*(?:가|를|이)?\s*승인/,
  /승인\s*후\s*(?:에\s*)?(?:고객)?\s*등록/,
  /동의서?\s*(?:접수|처리)\s*(?:대기|중)/,
  // KB 저장 뒤 실제 안내(2026-12-28): "신용정보활용동의서(II)미동의자 입니다. 보험상품에 대한 구매 권유 불가능한 고객입니다."
  // 팩스로 보낸 동의가 아직 KB 에 반영되지 않은 상태 — 저장되지 않으므로 나중에 다시 해도 된다.
  /미\s*동의\s*(?:자|고객)/,
  /구매\s*권유\s*(?:가\s*)?불가/
]

/** 문구가 'KB 동의 승인 아직 전'을 뜻하는지. */
export function isConsentPendingMessage(message: string | null | undefined): boolean {
  const text = String(message ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return false
  return KB_CONSENT_PENDING_PATTERNS.some((re) => re.test(text))
}

/** KB 동의 승인이 아직 확인되지 않아 고객등록을 진행할 수 없다는 신호 — 실패(종료)가 아니라 재시도 대상. */
export class KbConsentPendingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KbConsentPendingError'
  }
}

/**
 * 이 오류가 '동의 승인 대기'인지 — KbConsentPendingError 이거나, 메시지가 승인 대기 문구 패턴에 맞을 때.
 * (번들·직렬화를 거쳐 클래스 정체성이 사라져도 name 과 문구로 판별한다.)
 */
export function isConsentPendingFailure(err: unknown): boolean {
  if (err instanceof KbConsentPendingError) return true
  const name = err && typeof err === 'object' ? String((err as { name?: unknown }).name ?? '') : ''
  if (name === 'KbConsentPendingError') return true
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : String((err as { message?: unknown })?.message ?? '')
  return isConsentPendingMessage(msg)
}

/**
 * 인증번호(OTP) 문자가 늦어 이번 시도만 못 한 경우 — 고객등록 화면에 들어가기 전이라 다시 해도 안전하다.
 * 자동 고객등록에서는 중단하지 않고 승인 대기와 같은 백오프로 다시 시도한다.
 */
export class KbOtpTimeoutError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KbOtpTimeoutError'
  }
}

/**
 * 최종 제출은 눌렀지만 완료됐는지 확인하지 못한 경우 — 이미 등록됐을 수 있으므로
 * 완료로 표시하지도, 자동으로 다시 제출하지도 않는다(사람이 보험사 화면에서 확인).
 */
export class KbSubmitUnconfirmedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KbSubmitUnconfirmedError'
  }
}

function hasErrorName(err: unknown, name: string): boolean {
  return Boolean(err) && typeof err === 'object' && String((err as { name?: unknown }).name ?? '') === name
}

/** 보험사 화면이 열리지 않아 로그인도 하지 못했다 — 아무것도 누르기 전이므로 나중에 처음부터 다시 해도 된다. */
export class PortalNotOpenedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PortalNotOpenedError'
  }
}

export function isPortalNotOpenedFailure(err: unknown): boolean {
  return hasErrorName(err, 'PortalNotOpenedError')
}

export function isOtpTimeoutFailure(err: unknown): boolean {
  return hasErrorName(err, 'KbOtpTimeoutError')
}

export function isSubmitUnconfirmedFailure(err: unknown): boolean {
  return hasErrorName(err, 'KbSubmitUnconfirmedError')
}

/** 최종 제출 뒤 보험사가 띄운 안내 문구의 뜻. other = 뜻을 모르는 문구(완료로 보지 않는다). */
export type SubmitMessageKind = 'pending' | 'success' | 'question' | 'other'

const SUBMIT_SUCCESS_RE =
  /(?:등록|저장|접수|처리)\s*(?:이|가|을|를)?\s*(?:정상(?:적으로)?\s*)?(?:완료(?!\s*(?:후|전|시|하(?!였)))|되었|됐|하였습니다|했습니다)/
const SUBMIT_NOT_SUCCESS_RE = /않|못|안\s*(?:되|됐|된)|실패|오류|에러|불가|없습니다|아닙니다|이미|중복|확인해|입력해|바랍니다|주세요|주십시오/

export function classifySubmitMessage(message: string | null | undefined): SubmitMessageKind {
  const text = String(message ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return 'other'
  if (isConsentPendingMessage(text)) return 'pending'
  if (/\?|습니까|까요/.test(text)) return 'question'
  if (SUBMIT_SUCCESS_RE.test(text) && !SUBMIT_NOT_SUCCESS_RE.test(text)) return 'success'
  return 'other'
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 'HH:mm' (로컬 시각) — 메모에 '다음 확인 HH:mm' 으로 쓴다. */
export function formatHHmm(at: Date | string): string {
  const d = at instanceof Date ? at : new Date(at)
  if (Number.isNaN(d.getTime())) return '--:--'
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 완료 메모 — KB 기준: `[KB자동화] KB손해보험 고객등록 완료 (동의서 팩스 후 원패스 자동 처리)` */
export function autoRegisterDoneMemo(insurerName: string, tag = 'KB'): string {
  return `[${tag}자동화] ${insurerName} 고객등록 완료 (동의서 팩스 후 원패스 자동 처리)`
}

/** 승인 대기 메모 — `[KB자동화] 동의 승인 대기 중 (재시도 N회 · 다음 확인 HH:mm)` */
export function autoRegisterPendingMemo(input: { attempts: number; nextAt: Date | string; tag?: string }): string {
  const tag = input.tag ?? 'KB'
  return `[${tag}자동화] 동의 승인 대기 중 (재시도 ${input.attempts}회 · 다음 확인 ${formatHHmm(input.nextAt)})`
}

/** 인증번호 지연 메모 — `[KB자동화] 인증번호를 받지 못해 다시 시도합니다 (재시도 N회 · 다음 확인 HH:mm)` */
export function autoRegisterOtpRetryMemo(input: { attempts: number; nextAt: Date | string; tag?: string }): string {
  const tag = input.tag ?? 'KB'
  return `[${tag}자동화] 인증번호를 받지 못해 다시 시도합니다 (재시도 ${input.attempts}회 · 다음 확인 ${formatHHmm(input.nextAt)})`
}

/** 보험사 화면이 열리지 않은 메모 — `[KB자동화] KB 화면이 열리지 않아 다시 시도합니다 (재시도 N회 · 다음 확인 HH:mm)` */
export function portalRetryMemo(input: { attempts: number; nextAt: Date | string; tag?: string }): string {
  const tag = input.tag ?? 'KB'
  return `[${tag}자동화] ${tag} 화면이 열리지 않아 다시 시도합니다 (재시도 ${input.attempts}회 · 다음 확인 ${formatHHmm(input.nextAt)})`
}

/** 어느 진행 요청으로 저장했는지 구분하는 값 — 자동 시도(요청 없음)는 '0', 수동 요청은 요청 시각을 바꾼 짧은 글자. */
function registerRequestMark(requestedAt?: string | null): string {
  return faxSignatureMark(requestedAt) || '0'
}

/**
 * 제출 결과 미확인 메모 — 이미 등록됐을 수 있어 바로 다시 누르지 않게 안내한다.
 * 끝의 확인번호로 다른 PC 도 같은 요청을 다시 저장하지 않는다(blocksRegisterResubmit).
 */
export function autoRegisterUnconfirmedMemo(tag = 'KB', requestedAt?: string | null): string {
  return `[${tag}자동화] 고객등록 결과 확인 필요 — 이미 등록됐을 수 있으니 ${tag} 화면에서 먼저 확인하고, 등록이 안 됐을 때만 [${tag} 승인됨 · 고객등록 진행]을 눌러 주세요 (확인번호 ${registerRequestMark(requestedAt)})`
}

/**
 * 이 메모 때문에 고객등록을 다시 저장하면 안 되는지 — 서버 메모를 보므로 재시작·다른 PC 에서도 같다.
 * 메모가 남은 뒤 사람이 [승인됨 · 고객등록 진행]을 새로 누르면 확인번호가 달라져 풀린다.
 */
export function blocksRegisterResubmit(note: string | null | undefined, requestedAt?: string | null): boolean {
  const raw = String(note ?? '').trim()
  if (!/^\[[^\]]*자동화\] 고객등록 결과 확인 필요/.test(raw)) return false
  const mark = /\(확인번호 ([0-9a-z]+)\)/.exec(raw)?.[1]
  return !mark || mark === registerRequestMark(requestedAt)
}

/** 자동 재시도 종료 메모 — `[KB자동화] 자동 승인 대기 종료 — [KB 승인됨 · 고객등록 진행]으로 수동 재시도 가능` */
export function autoRegisterExhaustedMemo(tag = 'KB'): string {
  return `[${tag}자동화] 자동 승인 대기 종료 — [${tag} 승인됨 · 고객등록 진행]으로 수동 재시도 가능`
}

// ── 재시도 상태 (로컬 JSON) ───────────────────────────────────────────────────

export interface AutoRegisterEntry {
  /** 지금까지 시도한 횟수 (동의 승인 대기로 끝난 시도 포함) */
  attempts: number
  /** 최대 대기 기산 시각 (기본 consent_faxed_at · 새 수동 요청 뒤에는 그 시도 시각) */
  windowStartAt: string
  /** 다음 자동 확인 시각 */
  nextAttemptAt?: string
  /** 마지막 시도 시각 */
  lastAttemptAt?: string
  /** 이미 처리한 register_requested_at 값 — 같은 수동 요청으로는 한 번만 즉시 시도한다 */
  lastManualRequestedAt?: string
  /** 자동 재시도 종료 시각 (최대 대기 만료·되돌릴 수 없는 오류) */
  exhaustedAt?: string
  updatedAt: string
}

export interface AutoRegisterStateFile {
  version: 1
  entries: Record<string, AutoRegisterEntry>
}

export type AutoRegisterDecision =
  | { action: 'run'; attempt: number; manual: boolean; freshManual: boolean }
  | { action: 'wait'; attempt: number; attemptsDone: number; nextAt: string }
  | { action: 'exhausted'; needsMemo: boolean }

export interface AutoRegisterDecideInput {
  key: string
  manual: boolean
  /** register_requested_at (수동 요청) — 같은 수동 요청을 두 번 즉시 시도하지 않게 식별 */
  registerRequestedAt?: string
  /** consent_faxed_at */
  consentFaxedAt?: string
  now: Date
}

export interface AutoRegisterRecordInput {
  outcome: 'pending' | 'done' | 'hard'
  manual: boolean
  /** 이번 수동 요청이 처음 시도인지(새 수동 요청 → 즉시 시도분) */
  freshManual?: boolean
  registerRequestedAt?: string
  consentFaxedAt?: string
  now: Date
}

export interface AutoRegisterTracker {
  readonly statePath: string | null
  readonly backoffSec: readonly number[]
  readonly maxWaitMin: number
  entries(): Record<string, AutoRegisterEntry>
  get(key: string): AutoRegisterEntry | undefined
  decide(input: AutoRegisterDecideInput): AutoRegisterDecision
  /** 시도 결과 기록 — pending 이면 다음 확인 시각을 계산하고, done 이면 항목을 지운다. */
  record(key: string, input: AutoRegisterRecordInput): AutoRegisterEntry | null
  /** 최대 대기 만료 등으로 자동 재시도를 닫는다 (메모 문구는 호출부가 한 번 쓴다). */
  markExhausted(key: string, input: { consentFaxedAt?: string; now: Date }): AutoRegisterEntry
  clear(key: string): void
  save(): void
  reload(): void
}

export interface AutoRegisterTrackerOptions {
  /** 상태 파일 경로 — null/없으면 메모리에서만 센다(테스트·DRY_RUN 용) */
  statePath?: string | null
  backoffSec?: readonly number[]
  maxWaitMin?: number
  /** 상태 파일 읽기/쓰기 실패 경고 */
  onWarn?: (message: string) => void
}

function cleanEntry(entry: AutoRegisterEntry): AutoRegisterEntry {
  const out: AutoRegisterEntry = {
    attempts: entry.attempts,
    windowStartAt: entry.windowStartAt,
    updatedAt: entry.updatedAt
  }
  if (entry.nextAttemptAt) out.nextAttemptAt = entry.nextAttemptAt
  if (entry.lastAttemptAt) out.lastAttemptAt = entry.lastAttemptAt
  if (entry.lastManualRequestedAt) out.lastManualRequestedAt = entry.lastManualRequestedAt
  if (entry.exhaustedAt) out.exhaustedAt = entry.exhaustedAt
  return out
}

function parseEntry(raw: unknown): AutoRegisterEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const attempts = Number(r.attempts)
  const windowStartAt = typeof r.windowStartAt === 'string' ? r.windowStartAt : ''
  const updatedAt = typeof r.updatedAt === 'string' ? r.updatedAt : ''
  if (!Number.isFinite(attempts) || attempts < 0 || !windowStartAt) return null
  return cleanEntry({
    attempts: Math.floor(attempts),
    windowStartAt,
    updatedAt: updatedAt || windowStartAt,
    nextAttemptAt: typeof r.nextAttemptAt === 'string' ? r.nextAttemptAt : undefined,
    lastAttemptAt: typeof r.lastAttemptAt === 'string' ? r.lastAttemptAt : undefined,
    lastManualRequestedAt: typeof r.lastManualRequestedAt === 'string' ? r.lastManualRequestedAt : undefined,
    exhaustedAt: typeof r.exhaustedAt === 'string' ? r.exhaustedAt : undefined
  })
}

function loadState(statePath: string | null, onWarn?: (m: string) => void): Record<string, AutoRegisterEntry> {
  if (!statePath) return {}
  try {
    if (!existsSync(statePath)) return {}
    const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<AutoRegisterStateFile> | null
    const rawEntries = parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {}
    const out: Record<string, AutoRegisterEntry> = {}
    for (const [k, v] of Object.entries(rawEntries)) {
      const e = parseEntry(v)
      if (e) out[k] = e
    }
    return out
  } catch (e) {
    onWarn?.(
      `자동 고객등록 상태 파일을 읽지 못해 새로 셉니다(${statePath}): ${e instanceof Error ? e.message : String(e)}`
    )
    return {}
  }
}

export function createAutoRegisterTracker(opts: AutoRegisterTrackerOptions = {}): AutoRegisterTracker {
  const statePath = opts.statePath ? String(opts.statePath) : null
  const warn = opts.onWarn
  const backoffSec = (
    Array.isArray(opts.backoffSec) && opts.backoffSec.length > 0
      ? opts.backoffSec.filter((n) => Number.isFinite(n) && n >= 0)
      : [...AUTO_REGISTER_DEFAULT_BACKOFF_SEC]
  ) as number[]
  const safeBackoff = backoffSec.length > 0 ? backoffSec : [...AUTO_REGISTER_DEFAULT_BACKOFF_SEC]
  const maxWaitMin =
    typeof opts.maxWaitMin === 'number' && Number.isFinite(opts.maxWaitMin) && opts.maxWaitMin > 0
      ? opts.maxWaitMin
      : AUTO_REGISTER_DEFAULT_MAX_WAIT_MIN

  let state: Record<string, AutoRegisterEntry> = loadState(statePath, warn)

  function save(): void {
    if (!statePath) return
    try {
      const dir = dirname(statePath)
      if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
      const payload: AutoRegisterStateFile = { version: 1, entries: state }
      const tmp = `${statePath}.tmp`
      writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
      renameSync(tmp, statePath)
    } catch (e) {
      warn?.(`자동 고객등록 상태 파일을 저장하지 못했습니다(${statePath}): ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  function deadlineFor(key: string, consentFaxedAt: string | undefined, nowMs: number): number {
    const entry = state[key]
    const w = entry?.windowStartAt ? Date.parse(entry.windowStartAt) : NaN
    if (Number.isFinite(w)) return w + maxWaitMin * 60_000
    const c = consentFaxedAt ? Date.parse(consentFaxedAt) : NaN
    const base = Number.isFinite(c) ? c : nowMs
    return base + maxWaitMin * 60_000
  }

  return {
    statePath,
    backoffSec: safeBackoff,
    maxWaitMin,
    entries: () => state,
    get: (key) => state[key],
    decide(input) {
      const nowMs = input.now.getTime()
      const entry = state[input.key]
      const deadlineMs = deadlineFor(input.key, input.consentFaxedAt, nowMs)

      if (input.manual) {
        const reqKey = String(input.registerRequestedAt ?? '')
        const alreadyTried =
          Boolean(entry?.lastManualRequestedAt) && reqKey !== '' && entry?.lastManualRequestedAt === reqKey
        if (!alreadyTried) {
          // 새 수동 요청([KB 승인됨 · 고객등록 진행]) — 백오프·최대 대기·종료 상태를 모두 건너뛰고 지금 시도한다.
          return { action: 'run', attempt: 1, manual: true, freshManual: true }
        }
        // 이미 이 수동 요청으로 한 번 시도했다(승인 대기) — 다음 확인 시각까지 기다린다(같은 요청으로 KB 를 계속 두드리지 않게).
        if (entry?.exhaustedAt) return { action: 'exhausted', needsMemo: false }
        if (nowMs > deadlineMs) return { action: 'exhausted', needsMemo: !entry?.exhaustedAt }
        const nextAtMs = entry?.nextAttemptAt ? Date.parse(entry.nextAttemptAt) : NaN
        if (Number.isFinite(nextAtMs) && nowMs < nextAtMs) {
          return {
            action: 'wait',
            attempt: (entry?.attempts ?? 0) + 1,
            attemptsDone: entry?.attempts ?? 0,
            nextAt: new Date(nextAtMs).toISOString()
          }
        }
        return { action: 'run', attempt: (entry?.attempts ?? 0) + 1, manual: true, freshManual: false }
      }

      // 팩스 접수 뒤 자동 확인 — 최대 대기(deadline) 시각까지는 시도한다(deadline 초과 → 종료).
      if (entry?.exhaustedAt) return { action: 'exhausted', needsMemo: false }
      if (nowMs > deadlineMs) return { action: 'exhausted', needsMemo: true }
      if (!entry) {
        // 상태 파일이 없어도 consent_faxed_at 경과로 첫 확인 시각을 계산한다(워커 재시작 안전).
        const c = input.consentFaxedAt ? Date.parse(input.consentFaxedAt) : NaN
        const base = Number.isFinite(c) ? c : nowMs
        const firstAt = Math.min(base + safeBackoff[0] * 1000, deadlineMs)
        if (nowMs < firstAt) return { action: 'wait', attempt: 1, attemptsDone: 0, nextAt: new Date(firstAt).toISOString() }
        return { action: 'run', attempt: 1, manual: false, freshManual: false }
      }
      const nextAtMs = entry.nextAttemptAt ? Date.parse(entry.nextAttemptAt) : NaN
      if (Number.isFinite(nextAtMs) && nowMs < nextAtMs) {
        return {
          action: 'wait',
          attempt: entry.attempts + 1,
          attemptsDone: entry.attempts,
          nextAt: new Date(nextAtMs).toISOString()
        }
      }
      return { action: 'run', attempt: entry.attempts + 1, manual: false, freshManual: false }
    },
    record(key, input) {
      const prev = state[key]
      if (input.outcome === 'done') {
        if (prev) {
          delete state[key]
          save()
        }
        return null
      }
      const nowIso = input.now.toISOString()
      const nowMs = input.now.getTime()
      const freshManual = input.manual && input.freshManual === true
      const attempts = freshManual ? 1 : (prev?.attempts ?? 0) + 1
      const windowStartAt = freshManual ? nowIso : prev?.windowStartAt ?? input.consentFaxedAt ?? nowIso
      const deadlineMs = Date.parse(windowStartAt) + maxWaitMin * 60_000
      const next: AutoRegisterEntry = {
        attempts,
        windowStartAt,
        lastAttemptAt: nowIso,
        updatedAt: nowIso,
        ...(prev?.lastManualRequestedAt ? { lastManualRequestedAt: prev.lastManualRequestedAt } : {}),
        ...(input.manual && input.registerRequestedAt ? { lastManualRequestedAt: input.registerRequestedAt } : {})
      }
      if (input.outcome === 'pending' && nowMs <= deadlineMs) {
        const delaySec = safeBackoff[Math.min(attempts, safeBackoff.length - 1)]
        const nextAt = Math.min(nowMs + delaySec * 1000, deadlineMs)
        // 다음 확인 시각이 더 이상 남아 있지 않으면(최대 대기 도달) 자동 재시도를 닫는다.
        if (nextAt > nowMs) next.nextAttemptAt = new Date(nextAt).toISOString()
        else next.exhaustedAt = nowIso
      } else {
        // 최대 대기 만료(now > deadline) 또는 되돌릴 수 없는 오류 → 자동 재시도 종료
        next.exhaustedAt = nowIso
      }
      state[key] = cleanEntry(next)
      save()
      return state[key]
    },
    markExhausted(key, input) {
      const prev = state[key]
      const nowIso = input.now.toISOString()
      const entry = cleanEntry({
        attempts: prev?.attempts ?? 0,
        windowStartAt: prev?.windowStartAt ?? input.consentFaxedAt ?? nowIso,
        lastAttemptAt: prev?.lastAttemptAt,
        lastManualRequestedAt: prev?.lastManualRequestedAt,
        exhaustedAt: prev?.exhaustedAt ?? nowIso,
        updatedAt: nowIso
      })
      state[key] = entry
      save()
      return entry
    },
    clear(key) {
      if (!state[key]) return
      delete state[key]
      save()
    },
    save,
    reload() {
      state = loadState(statePath, warn)
    }
  }
}

/** KB_AUTO_REGISTER_BACKOFF_SEC 해석 — 쉼표·공백 구분 0 이상의 정수(초, 0=팩스 직후 즉시). 잘못된 값은 기본값으로. */
export function parseAutoRegisterBackoffSec(raw: unknown): number[] {
  const parts = String(raw ?? '')
    .split(/[,\s]+/)
    .map((v) => v.trim())
    .filter((v) => v !== '')
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n) && n >= 0)
    .map((n) => Math.floor(n))
  return parts.length > 0 ? parts : [...AUTO_REGISTER_DEFAULT_BACKOFF_SEC]
}

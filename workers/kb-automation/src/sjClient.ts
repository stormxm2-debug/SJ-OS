import { normalizeInsurerName } from '../../../src/shared/insurance/insurerName'
import { kbJobSettingKey, normalizeJob } from '../../../src/shared/insurance/kbRegisterInfo'
import { otpMatchesInsurer } from '../../../src/shared/insurance/otpInsurerFilter'
import {
  REGISTRATION_CONSENT_KB_TARGET,
  REGISTRATION_FAX_DEFAULTS,
  registrationConsentFaxForInsurer
} from '../../../src/shared/insurance/registrationConsentFax'
import {
  registrationInsurerDef,
  registrationInsurerFromTarget,
  registrationInsurerTag
} from '../../../src/shared/insurance/registrationInsurerRegistry'
import {
  blocksFaxResend,
  faxSignatureMark,
  parseRegistrationFaxResendNote
} from '../../../src/shared/insurance/registrationFaxNote'
import { normalizeKoreanPhoneNumber } from '../../../src/shared/phone'
import {
  checkPreConsentRow,
  isSignedToday,
  signedDayLabel,
  type PreConsent
} from '../../../src/renderer/src/services/insurance-claim/registrationPreConsent'
import type { Logger } from './logger'
import type { EnfaxOtpClaim, EnfaxOtpSms } from './enfaxOtpRelay'
import type { FormAgentRequest, FormDecision, FormHelper } from './formAgent'
import type { ScreenAgentRequest, ScreenDecision, ScreenHelper } from './screenAgent'
import { extractEnfaxOtp } from '../../../src/shared/insurance/enfaxOtpRelay'
import {
  mapEnfaxQueueRow,
  type EnfaxQueueFinishStatus,
  type EnfaxQueueItem,
  type EnfaxQueueKind
} from './enfaxQueueWorker'
import {
  mapSmsOutboxRow,
  type SmsOutboxFinishInput,
  type SmsOutboxItem
} from './smsOutboxWorker'
import { createCoverageAnalysisStore, type CoverageAnalysisStore } from './coverageAnalysisStore'
import { workerSlotKey, type WorkerSlotRow } from './workerLease'
import { blocksRegisterResubmit } from './autoRegister'

/**
 * SJ-OS Supabase 클라이언트 (워커용).
 *
 * - **회원별 격리**: 이 클라이언트는 로그인한 직원(`staffId` = auth uid) **본인의 요청·본인의 OTP 만** 읽는다.
 *   `staff_id = staffId` 필터가 없으면 조회를 거부한다(다른 회원 요청을 자기 보험사 계정으로 처리하지 않게).
 * - `customer_registrations` 에서 status='requested' + staff_id=본인 인 행을 보험사별로 필터해 고른다
 *   (예: 'kb손해' · '삼성손해' — normalizeInsurerName 정확 매칭).
 * - `otp_codes` 에서 **staff_id=본인** · sinceIso 이후 · expires_at > now 인 최신 OTP 를 읽는다 — insurer 를 주면
 *   그 보험사(normalizeInsurerName 별칭 허용) OTP만 고른다(다른 보험사 번호로 폴백하지 않음). 값은 로그 금지.
 * - 워커가 수행하는 갱신(메모·팩스 접수 표시·완료 + 고객 보험사 병합)은 SECURITY DEFINER RPC
 *   (`registration_worker_mark_note` · `registration_worker_mark_faxed` · `registration_worker_mark_done`)로 보낸다
 *   — 서버가 "그 요청의 staff_id 본인 또는 대표·관리자·총무"인지 확인한다. RPC 가 아직 없는 DB 에서는
 *   기존 표 UPDATE 로 내려가되 `.select('id')` 로 0행(권한 없음)을 조용한 성공으로 넘기지 않는다.
 * - `send-claim-fax` 엣지 함수로 그 보험사의 고객등록동의서 전용 대상만 보낸다
 *   (목적지 FAX 는 서버가 정한다 — 클라이언트는 번호를 보내지 않는다).
 * - DRY_RUN=true 이면 팩스 발송 · 상태 변경(메모/완료)을 절대 실행하지 않는다.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

/** KB 고객등록 동의서 전용 대상 이름 (send-claim-fax 화이트리스트 키) */
export const KB_CONSENT_TARGET = REGISTRATION_CONSENT_KB_TARGET
/** KB 고객등록 동의서 공식 접수 FAX (표시용 — 실제 목적지는 서버가 정한다) */
export const KB_CONSENT_FAX = REGISTRATION_FAX_DEFAULTS.KB손해보험.fax
export const KB_CONSENT_FAX_DIGITS = KB_CONSENT_FAX.replace(/\D/g, '')
export const KB_CONSENT_DOC_TYPE = '고객등록동의서'
export const KB_INSURER_NAME = 'KB손해보험'

export interface KbCustomerInfo {
  name?: string
  phone?: string
  rrn?: string
  birthDate?: string
  address?: string
  email?: string
  job?: string
  memo?: string
}

export interface KbRegistration {
  id: string
  /** 이 요청을 올린 직원(auth uid) — 워커는 본인 요청만 처리한다 */
  staffId: string
  customerId: string
  customerName: string
  insurers: string[]
  status: string
  requestedAt: string
  /** 동의서 팩스 접수 시각(있으면 승인 대기) */
  consentFaxedAt?: string
  /** KB 승인 뒤 [고객등록 진행] 요청 시각 — 있으면 동의서 PDF·팩스 없이 고객등록만 진행 */
  registerRequestedAt?: string
  customer?: KbCustomerInfo
}

export interface OtpRow {
  id: string
  code: string | null
  created_at: string
  expires_at: string
  insurer?: string | null
  sender?: string | null
  /** OTP 를 받은 직원 — 워커는 본인 OTP 만 쓴다 */
  staff_id?: string | null
}

/** 고객 서명 조회 결과 — none: 아직 안 받음 · old: 오늘 받은 서명이 아님 · faxed: 팩스 접수 후 KB 승인 대기 ·
 *  register_only: KB 승인이 확인돼 [고객등록 진행] 이 눌린 요청(동의서 PDF·팩스 생략, 고객등록만) ·
 *  kb_registered: 같은 요청에 다른 보험사가 섞여 KB 등록만 끝난 요청(다시 등록하지 않는다) ·
 *  register_unconfirmed: 고객등록 [저장]은 눌렀는데 완료를 확인하지 못한 요청(사람이 확인하고 새로 요청할 때까지 다시 저장하지 않는다) ·
 *  fax_unconfirmed: 이 서명으로 [팩스보내기]를 눌렀는데 완료를 확인하지 못한 요청(사람이 확인할 때까지 다시 보내지 않는다) ·
 *  invalid: 쓸 수 없거나 조회 실패 */
export type PreConsentLookup =
  /** note: 지금 요청 메모 · resendToken: 사람이 '안 나갔음'을 확인하고 다시 보내기를 누른 요청 번호 */
  | { status: 'ok'; consent: PreConsent; note?: string; resendToken?: string }
  | { status: 'fax_unconfirmed' }
  | { status: 'register_only'; requestedAt?: string; faxedAt?: string }
  | { status: 'kb_registered'; faxedAt?: string }
  | { status: 'register_unconfirmed'; faxedAt?: string }
  | { status: 'none' }
  | { status: 'old'; signedOn: string }
  | { status: 'faxed'; faxedAt?: string }
  | { status: 'invalid'; reason: string }

/** 이 조회 결과로 지금 돌릴 세션 — 'consent'(동의서 PDF·팩스) · 'register'(승인 후 고객등록만) · null(보류). */
export function registrationModeForLookup(
  lookup: PreConsentLookup,
  opts: { registerOnly?: boolean } = {}
): 'consent' | 'register' | null {
  if (lookup.status === 'register_only') return 'register'
  if (lookup.status === 'ok') return opts.registerOnly === true ? null : 'consent'
  return null
}

/** 이 요청을 지금 처리하지 않는 이유 — 진행할 수 있으면 null. 시험 실행도 같은 기준을 쓴다. */
export function consentHoldReason(
  lookup: PreConsentLookup,
  insurerName = 'KB',
  opts: { registerOnly?: boolean } = {}
): string | null {
  if (lookup.status === 'register_only') return null
  if (lookup.status === 'kb_registered') {
    return `${insurerName} 고객등록은 이미 끝났습니다 — 같은 요청의 다른 보험사는 별도 처리한 뒤 SJ 앱에서 [완료]를 눌러 주세요.`
  }
  if (lookup.status === 'ok') {
    if (opts.registerOnly === true) {
      return `고객등록만(registerOnly) 실행 중입니다 — 동의서 팩스·승인이 끝나고 [KB 승인됨 · 고객등록 진행] 이 눌린 요청만 진행합니다.`
    }
    return null
  }
  if (lookup.status === 'register_unconfirmed') {
    return (
      `${insurerName} 고객등록이 이미 저장됐을 수 있어 다시 저장하지 않습니다. ` +
      `${insurerName} 화면에서 먼저 확인한 뒤, 등록돼 있으면 SJ 앱에서 [완료]를, 안 돼 있으면 [KB 승인됨 · 고객등록 진행]을 눌러 주세요.`
    )
  }
  if (lookup.status === 'fax_unconfirmed') {
    return (
      `${insurerName} 동의서 팩스가 이미 나갔을 수 있어 다시 보내지 않습니다(중복 발송 방지). ` +
      '엔팩스 발송결과를 확인한 뒤 SJ 앱 고객등록 관리에서 [나갔음 · 접수로 표시] 또는 [안 나갔음 · 다시 보내기]를 눌러 주세요.'
    )
  }
  if (lookup.status === 'faxed') return `동의서 팩스 접수 완료 — ${insurerName} 승인을 기다리는 중입니다.`
  if (lookup.status === 'none') return '고객 서명 대기 — SJ 앱에서 서명을 받으면 바로 진행합니다.'
  if (lookup.status === 'old') {
    return (
      `서명한 날(${lookup.signedOn})이 오늘과 달라 다시 서명받아야 합니다(동의서 발급일과 작성일이 어긋남). ` +
      'SJ 앱 고객등록 관리에서 [서명 지우고 다시 받기]를 눌러 오늘 서명을 받으면 바로 진행합니다.'
    )
  }
  return `${lookup.reason} 서명을 확인할 때까지 보류합니다.`
}

/** 만 14세 미만인지(한국 날짜) — 주민번호를 알 수 없으면 false. */
export function isUnder14(rrn: string | undefined, now: Date = new Date()): boolean {
  const m = /^(\d{2})(\d{2})(\d{2})([1-8])\d{6}$/.exec(String(rrn ?? '').replace(/\D/g, ''))
  if (!m) return false
  const birth = Number(`${/[3478]/.test(m[4]) ? 20 : 19}${m[1]}${m[2]}${m[3]}`)
  const today = Number(new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, ''))
  return today - birth < 140_000
}

/** KB 가 동의서 [출력]에서 막는다(2027-01-02 확인: "만 14세 미만 아동은 법정대리인이 반드시 서명해야 합니다"). */
export const KB_GUARDIAN_MEMO =
  '[KB자동화] 만 14세 미만 고객 — KB 동의서에 법정대리인(부모) 서명이 꼭 있어야 해서 진행하지 않았습니다. 팩스는 보내지 않았습니다. 총무가 직접 등록해 주세요.'

/** customer_registrations 원문 행 → 워커 모델 */
export function mapKbRegistrationRow(r: Record<string, any>): KbRegistration {
  const cust = (r.customer ?? null) as Record<string, any> | null
  return {
    id: String(r.id),
    staffId: String(r.staff_id ?? ''),
    customerId: String(r.customer_id ?? cust?.id ?? ''),
    customerName: cust && cust.name != null ? String(cust.name) : '',
    insurers: Array.isArray(r.insurers) ? (r.insurers as unknown[]).map(String) : [],
    status: String(r.status ?? ''),
    requestedAt: String(r.requested_at ?? ''),
    consentFaxedAt: r.consent_faxed_at != null && String(r.consent_faxed_at).trim() ? String(r.consent_faxed_at) : undefined,
    registerRequestedAt:
      r.register_requested_at != null && String(r.register_requested_at).trim() ? String(r.register_requested_at) : undefined,
    customer: cust
      ? {
          name: cust.name != null ? String(cust.name) : undefined,
          phone: cust.phone != null ? String(cust.phone) : undefined,
          rrn: cust.rrn != null ? String(cust.rrn) : undefined,
          birthDate: cust.birth_date != null ? String(cust.birth_date) : undefined,
          address: cust.address != null ? String(cust.address) : undefined,
          email: cust.email != null ? String(cust.email) : undefined,
          job: cust.job != null ? String(cust.job) : undefined,
          memo: cust.memo != null ? String(cust.memo) : undefined
        }
      : undefined
  }
}

/** 이 행이 지정 보험사(key)의 고객등록 '대기(requested)' 인가. 다른 회사(예: KB라이프·KB생명)는 키가 달라 자동 제외된다. */
export function isPendingRegistrationFor(
  row: Pick<KbRegistration, 'status' | 'insurers'> | null | undefined,
  insurerKey: string
): boolean {
  if (!row) return false
  if (String(row.status ?? '') !== 'requested') return false
  const want = normalizeInsurerName(insurerKey)
  if (!want) return false
  return Array.isArray(row.insurers) && row.insurers.some((i) => normalizeInsurerName(i) === want)
}

/** 대기 목록에서 지정 보험사(key) 건만 남긴다. */
export function filterPendingRegistrationsFor<T extends Pick<KbRegistration, 'status' | 'insurers'>>(
  rows: readonly T[] | null | undefined,
  insurerKey: string
): T[] {
  return (rows ?? []).filter((r) => isPendingRegistrationFor(r, insurerKey))
}

/** 이 행이 KB손해보험 고객등록 '대기(requested)' 인가. KB라이프·KB생명은 제외. */
export function isKbPendingRegistration(row: Pick<KbRegistration, 'status' | 'insurers'> | null | undefined): boolean {
  return isPendingRegistrationFor(row, 'kb손해')
}

/** 대기 목록에서 KB손해보험 건만 남긴다. */
export function filterPendingKbRegistrations<T extends Pick<KbRegistration, 'status' | 'insurers'>>(rows: readonly T[] | null | undefined): T[] {
  return filterPendingRegistrationsFor(rows, 'kb손해')
}

/** 지정 보험사(key) 외 다른 보험사(기타 제외)가 같은 요청에 섞여 있는지 — 있으면 이 요청 전체를 '완료'로 바꾸면 안 된다. */
export function otherInsurersInRegistration(
  insurers: readonly string[] | null | undefined,
  currentInsurerKey = 'kb손해'
): string[] {
  const current = normalizeInsurerName(currentInsurerKey) || currentInsurerKey
  return (insurers ?? []).filter((i) => {
    const key = normalizeInsurerName(i)
    return key !== '' && key !== current && String(i).trim() !== '기타'
  })
}

export interface PickFreshOtpOptions {
  /** 이 시각(ISO) 이후에 수신된 코드만 (보통 인증번호 요청 직전 시각) */
  sinceIso: string
  /** 현재 시각 (기본 Date.now()) */
  now?: number | Date
  /**
   * 지정 보험사명(예: 'KB손해보험' · 'kb손해'). 주면 그 보험사 OTP만 고른다
   * (normalizeInsurerName 별칭 혼용 · KB라이프 제외 · 다른 보험사 번호로 폴백하지 않음). 생략하면 보험사 무관.
   */
  insurer?: string | null
}

/**
 * otp_codes 행 중 sinceIso 이후 + 아직 살아 있는(expires_at > now) 최신 1건.
 * 만료 경계(expires_at === now)는 이미 만료로 본다. (앱 otpRelayService.latestLiveCode 와 같은 규칙)
 * insurer 를 주면 그 보험사 OTP만 후보로 본다.
 */
export function pickFreshOtp<T extends Pick<OtpRow, 'code' | 'created_at' | 'expires_at' | 'insurer' | 'sender'>>(
  rows: readonly T[] | null | undefined,
  opts: PickFreshOtpOptions
): T | null {
  const nowMs = opts.now instanceof Date ? opts.now.getTime() : Number(opts.now ?? Date.now())
  const sinceMs = Date.parse(opts.sinceIso)
  if (!Number.isFinite(nowMs) || !Number.isFinite(sinceMs)) return null
  const wantInsurer = String(opts.insurer ?? '').trim()
  let best: T | null = null
  let bestCreated = -Infinity
  for (const row of rows ?? []) {
    if (!row || !String(row.code ?? '').trim()) continue
    if (wantInsurer && !otpMatchesInsurer(row, wantInsurer)) continue
    const created = Date.parse(row.created_at)
    if (!Number.isFinite(created) || created < sinceMs) continue
    const expires = Date.parse(row.expires_at)
    if (!Number.isFinite(expires) || expires <= nowMs) continue
    if (!best || created > bestCreated) {
      best = row
      bestCreated = created
    }
  }
  return best
}

// ── Supabase 클라이언트 ───────────────────────────────────────────────────────

export interface SupabaseLike {
  from: (table: string) => any
  rpc?: (fn: string, args?: Record<string, unknown>) => Promise<{ data?: any; error?: any }>
  storage: {
    from: (bucket: string) => {
      upload: (path: string, file: any, opts?: any) => Promise<{ error?: any }>
      /** 비공개 버킷 파일 내려받기(claim-fax 보관함의 청구서 PDF) */
      download?: (path: string) => Promise<{ data?: any; error?: any }>
    }
  }
  auth?: {
    getSession?: () => Promise<{ data?: { session?: { user?: { id?: string }; access_token?: string } } }>
    getUser?: () => Promise<{ data?: { user?: { id?: string } } }>
  }
}

export interface SjClientDeps {
  client: SupabaseLike | null
  dryRun: boolean
  /** 로그인한 직원 ID(auth uid). 본인 요청·본인 OTP 조회와 회원별 워커 락 키에 필수. */
  staffId?: string | null
  functionsUrl: string
  anonKey: string
  fetchFn?: typeof fetch
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  otpPollMs?: number
  logger?: Pick<Logger, 'info' | 'warn' | 'error'>
}

export interface WaitForFreshOtpInput {
  sinceIso: string
  timeoutMs: number
  /** 지정 보험사명(예: 'KB손해보험') — 주면 그 보험사 OTP만 기다린다. 생략하면 보험사 무관. */
  insurer?: string | null
}

export interface OtpResult {
  id: string
  code: string
  createdAt: string
  expiresAt: string
}

export interface SendConsentFaxInput {
  pdfBytes: Uint8Array
  fileName: string
  customerId?: string | null
  customerName?: string | null
  note?: string
  /** 고객등록 동의서 고정 대상명 (생략 시 KB손해보험 고객등록동의서) */
  target?: string
  /** 표시용 FAX — 서버 목적지는 서버가 정한다. 생략 시 KB 대상의 공개 동의서 인쇄값 */
  fax?: string
  /** 보험사명 — 메모·문서 종류 표시용 */
  insurerName?: string
  /** 문서 종류 (기본 '고객등록동의서') */
  docType?: string
}

export interface SendConsentFaxResult {
  ok: boolean
  /** DRY_RUN 등으로 실제 발송을 하지 않았는지 */
  skipped?: boolean
  reason?: string
  submissionId?: string | null
  fax?: string
  target?: string
  results?: { insurer: string; ok: boolean; status?: string; code?: string; error?: string }[]
  error?: string
  /** 보내기는 눌렀지만 완료를 확인하지 못함(결과불명 포함) — 다시 보내기 전에 발송결과 확인이 필요하다 */
  unconfirmed?: boolean
}

export interface MarkResult {
  ok: boolean
  skipped?: boolean
  error?: string
  /** 이 요청 행을 완료로 바꿨는지 (KB 외 다른 보험사가 섞여 있으면 false + 메모만) */
  rowDone?: boolean
  otherInsurers?: string[]
}

// customers 테이블에는 email 컬럼이 없다(스키마 baseline.sql 확인) — 존재하는 컬럼만 select 한다.
const REG_SELECT_COLS =
  'id, staff_id, customer_id, insurers, status, requested_at, consent_faxed_at, register_requested_at, customer:customers(id, name, phone, rrn, birth_date, address, job, memo)'

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** 워커 갱신 RPC 호출 결과 — handled=false 는 "RPC 가 아직 없는 DB"(기존 표 UPDATE 로 내려간다). */
type WorkerRpcOutcome = { handled: boolean; ok: boolean; error?: string }

function isMissingFunctionError(code: string, message: string): boolean {
  return (
    code === '42883' ||
    code === 'PGRST202' ||
    /could not find the function|function .* does not exist/i.test(message)
  )
}

export function createSjClient(deps: SjClientDeps) {
  const { client, dryRun, functionsUrl, anonKey } = deps
  const fetchFn = deps.fetchFn ?? fetch
  const now = deps.now ?? (() => new Date())
  const sleep = deps.sleep ?? defaultSleep
  const otpPollMs = deps.otpPollMs ?? 2000
  const log = deps.logger
  const staffId = String(deps.staffId ?? '').trim()

  /** 회원별 격리 — 본인 staff_id 없이 요청·OTP 를 조회하면 다른 회원 것을 집을 수 있으므로 거부한다. */
  function requireStaffId(action: string): string {
    if (!staffId) {
      throw new Error(
        `${action}: 로그인한 직원 ID(staff_id)를 확인할 수 없습니다 — SJ-OS 직원 계정으로 로그인해야 본인 요청만 처리할 수 있습니다.`
      )
    }
    return staffId
  }

  /**
   * 워커 갱신은 SECURITY DEFINER RPC 로 보낸다(서버가 요청자 본인/대표·관리자·총무인지 확인).
   * RPC 가 아직 없는 DB(마이그레이션 전)면 handled=false 로 돌려 기존 표 UPDATE 로 내려간다.
   */
  async function callWorkerRpc(fn: string, args: Record<string, unknown>): Promise<WorkerRpcOutcome> {
    const rpc = client?.rpc
    if (!client || typeof rpc !== 'function') return { handled: false, ok: false }
    let res: { data?: any; error?: any }
    try {
      res = await rpc.call(client, fn, args)
    } catch (e) {
      const msg = e instanceof Error ? e.message : '알 수 없는 오류'
      if (isMissingFunctionError('', msg)) return { handled: false, ok: false }
      return { handled: true, ok: false, error: msg }
    }
    const error = res?.error
    if (error) {
      const code = String(error.code ?? '')
      const msg = String(error.message ?? '')
      if (isMissingFunctionError(code, msg)) return { handled: false, ok: false }
      if (code === '42501') {
        return {
          handled: true,
          ok: false,
          error: '이 계정으로는 바꿀 수 없습니다 — 요청한 본인 또는 대표·관리자·총무만 바꿀 수 있습니다.'
        }
      }
      return { handled: true, ok: false, error: msg || '알 수 없는 오류' }
    }
    const data = res?.data
    const ok =
      data === true ||
      (Array.isArray(data) && data[0] === true) ||
      (data !== null && typeof data === 'object' && (data as { ok?: unknown }).ok === true)
    return { handled: true, ok }
  }

  async function markNote(id: string, note: string): Promise<MarkResult> {
    if (dryRun) return { ok: true, skipped: true }
    const text = String(note ?? '').trim()
    if (!text) return { ok: false, error: '메모 내용이 비어 있습니다.' }
    if (!client) return { ok: false, error: 'Supabase 클라이언트가 연결되지 않았습니다.' }
    const viaRpc = await callWorkerRpc('registration_worker_mark_note', {
      p_registration_id: id,
      p_note: text
    })
    if (viaRpc.handled) {
      return viaRpc.ok ? { ok: true } : { ok: false, error: `메모 저장 실패: ${viaRpc.error ?? '바뀐 요청이 없습니다.'}` }
    }
    // 마이그레이션 전 — 대표·관리자·총무만 RLS 로 성공한다. 0행이면 조용한 성공 대신 실패.
    const { data, error } = await client.from('customer_registrations').update({ note: text }).eq('id', id).select('id')
    if (error) return { ok: false, error: `메모 저장 실패: ${error.message ?? '알 수 없는 오류'}` }
    if (!Array.isArray(data) || data.length === 0) {
      return { ok: false, error: '메모 저장 실패: 바뀐 요청이 없습니다(본인 요청이 아니거나 권한이 없습니다).' }
    }
    return { ok: true }
  }

  async function fetchRequestedRegistrations(): Promise<KbRegistration[]> {
    if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
    const me = requireStaffId('고객등록 대기 조회')
    const { data, error } = await client
      .from('customer_registrations')
      .select(REG_SELECT_COLS)
      .eq('status', 'requested')
      .eq('staff_id', me)
      .order('requested_at', { ascending: true })
      .limit(50)
    if (error) throw new Error(`고객등록 대기 조회 실패: ${error.message ?? '알 수 없는 오류'}`)
    // 서버 필터(.eq('staff_id'))에 더해 응답 행도 한 번 더 거른다 — 남의 요청은 절대 처리하지 않는다.
    return ((data as Record<string, any>[]) ?? []).map(mapKbRegistrationRow).filter((r) => r.staffId === me)
  }

  function slotError(error: { message?: string; code?: string }): Error {
    if (String(error.code ?? '') === '42501') {
      return new Error('이 SJ 계정은 표시를 남길 권한이 없습니다(재직 직원 계정으로 로그인 필요)')
    }
    return new Error(error.message ?? '알 수 없는 오류')
  }

  async function sessionInfo(): Promise<{ userId: string | null; accessToken: string | null }> {
    try {
      const res = await client?.auth?.getSession?.()
      const s = res?.data?.session
      if (s?.user?.id) return { userId: s.user.id, accessToken: s.access_token ?? null }
    } catch {
      /* fallthrough */
    }
    try {
      const res = await client?.auth?.getUser?.()
      if (res?.data?.user?.id) return { userId: res.data.user.id, accessToken: null }
    } catch {
      /* ignore */
    }
    return { userId: null, accessToken: null }
  }

  /** 서버의 AI(worker-screen-agent)에게 묻는다 */
  const askWorkerAgent = async (request: unknown): Promise<{ ok: true; decision: Record<string, unknown> } | { ok: false; error: string }> => {
    if (dryRun) return { ok: false, error: 'DRY_RUN 이라 AI 에게 묻지 않습니다.' }
    const { accessToken } = await sessionInfo()
    if (!accessToken) return { ok: false, error: 'SJ 로그인이 풀려 AI 에게 묻지 못했습니다.' }
    let res: Response
    try {
      res = await fetchFn(`${functionsUrl.replace(/\/+$/, '')}/worker-screen-agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: anonKey, Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(65_000)
      })
    } catch {
      return { ok: false, error: 'AI 서버에 연결하지 못했습니다.' }
    }
    const data = (await res.json().catch(() => null)) as { success?: boolean; error?: string; decision?: Record<string, unknown> } | null
    const d = data?.decision
    if (!res.ok || !data?.success || !d) return { ok: false, error: data?.error ?? `AI 서버 오류 (HTTP ${res.status})` }
    return { ok: true, decision: d }
  }

  return {
    /** 겹침 방지 표시(어느 PC 가 일하는지) 읽기 — 회원별 키(registration_worker_slot:<staffId>)만. workerLease.ts 참고. */
    async readWorkerSlot(): Promise<WorkerSlotRow> {
      if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
      const key = workerSlotKey(requireStaffId('겹침 방지 표시 조회'))
      const { data, error } = await client.from('app_settings').select('value').eq('key', key).limit(1)
      if (error) throw slotError(error)
      const row = (data as { value: string | null }[] | null)?.[0]
      return { exists: Boolean(row), value: row?.value ?? null }
    },

    /** 겹침 방지 표시 쓰기 — 회원별 키에, 읽은 값 그대로일 때만. PC 이름·시각뿐이라 DRY_RUN 에서도 쓴다. */
    async writeWorkerSlot(prev: WorkerSlotRow, value: string): Promise<boolean> {
      if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
      const key = workerSlotKey(requireStaffId('겹침 방지 표시 저장'))
      const updated_at = now().toISOString()
      if (!prev.exists) {
        const { error } = await client.from('app_settings').insert({ key, value, updated_at })
        if (!error) return true
        if (String(error.code ?? '') === '23505') return false
        throw slotError(error)
      }
      const target = client.from('app_settings').update({ value, updated_at }).eq('key', key)
      const { data, error } = await (prev.value === null ? target.is('value', null) : target.eq('value', prev.value)).select('key')
      if (error) throw slotError(error)
      return Array.isArray(data) && data.length > 0
    },

    /** 마지막으로 막힌 화면의 모양(고객 정보 없음). 대표·관리자 계정일 때만 저장되고, 매번 덮어쓴다. */
    async saveScreenReport(report: string): Promise<void> {
      if (!client) return
      const at = now().toISOString()
      await client.from('app_settings').upsert({ key: `kb_screen_report:${requireStaffId('화면 모양 저장')}`, value: `${at}\n${report}`, updated_at: at })
    },

    /**
     * 연습 요청 하나를 꺼낸다 — registration_practice:<직원> 값 {"id":"요청 id","at":"시각"}. 30분이 지난 것은 하지 않는다.
     * 꺼내면서 지우므로 같은 요청을 두 번 하지 않는다.
     */
    async takePractice(): Promise<string | null> {
      if (!client || !staffId) return null
      const key = `registration_practice:${staffId}`
      const { data, error } = await client.from('app_settings').select('value').eq('key', key).limit(1)
      const raw = error ? null : (data as { value: string | null }[] | null)?.[0]?.value
      if (!raw) return null
      const at = now()
      const { data: taken, error: failed } = await client.from('app_settings').update({ value: '', updated_at: at.toISOString() }).eq('key', key).eq('value', raw).select('key')
      if (failed || !(taken as unknown[] | null)?.length) return null
      try {
        const ask = JSON.parse(raw) as { id?: unknown; at?: unknown }
        const age = at.getTime() - Date.parse(String(ask.at))
        return typeof ask.id === 'string' && age < 30 * 60_000 ? ask.id : null
      } catch {
        return null
      }
    },

    /** 워커가 어느 코드로 도는지, 새 코드를 받지 못했으면 왜인지 */
    async saveUpdateStatus(message: string): Promise<void> {
      if (!client || !staffId) return
      const at = now().toISOString()
      await client.from('app_settings').upsert({ key: `worker_update:${staffId}`, value: `${at} ${message}`.slice(0, 400), updated_at: at })
    },

    /** SJ 직업에 맞춰 관리자가 골라 둔 KB 직업 이름. 없거나 못 읽으면 빈 글자. */
    async readKbJobName(job: string): Promise<string> {
      if (!client || !normalizeJob(job)) return ''
      const { data, error } = await client.from('app_settings').select('value').eq('key', kbJobSettingKey(job)).limit(1)
      if (error) return ''
      return normalizeJob((data as { value: string | null }[] | null)?.[0]?.value)
    },

    /** customer_registrations: status='requested' 전체 (보험사 필터 전) */
    async fetchRequestedRegistrations(): Promise<KbRegistration[]> {
      return fetchRequestedRegistrations()
    },

    /** customer_registrations: status='requested' + 지정 보험사(key) 필터 */
    async fetchPendingRegistrationsForInsurer(insurerKey: string): Promise<KbRegistration[]> {
      const rows = await fetchRequestedRegistrations()
      return filterPendingRegistrationsFor(rows, insurerKey)
    },

    /** customer_registrations: status='requested' + KB손해보험(kb손해) 필터 (기존 이름 유지) */
    async fetchPendingKbRegistrations(): Promise<KbRegistration[]> {
      const rows = await fetchRequestedRegistrations()
      return filterPendingKbRegistrations(rows)
    },

    /**
     * 직원 휴대폰·PC의 SJ 앱에서 받은 이 고객의 **일괄** 동의·서명 (registration_pre_consents).
     * 한 요청에 서명 1개 — 이 요청의 모든 손해보험사가 같은 서명을 쓴다.
     * 저장된 동의 번호는 공통 상한(1~12)으로 검사하고, 이 보험사에 없는 번호(예: KB의 10~12)는
     * PDF 를 채울 때 slotsForAgreedItems 가 자동으로 건너뛴다.
     * ⚠ 서명 값은 절대 로그에 찍지 않는다.
     */
    async fetchPreConsent(reg: Pick<KbRegistration, 'id' | 'customerName'>, insurerKey?: string): Promise<PreConsentLookup> {
      // insurerKey 는 기존 호출부 호환용 — 일괄 서명은 보험사와 무관하게 같은 상한(12)으로 읽는다.
      void insurerKey
      if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
      const failed = (e: { message?: string }): PreConsentLookup => ({
        status: 'invalid',
        reason: `고객 서명 조회 실패: ${e.message ?? '알 수 없는 오류'}`
      })
      // register_requested_at(20261225) · kb_registered_at(20261225 …_partial) 컬럼이 아직 없는 DB 에서도
      // 기존 동작을 유지한다 — 있는 컬럼부터 단계적으로 다시 읽는다.
      const isMissingColumn = (e: { code?: string; message?: string }): boolean => {
        const code = String(e.code ?? '')
        const msg = String(e.message ?? '')
        return code === '42703' || /does not exist|could not find/i.test(msg)
      }
      const readState = (cols: string): Promise<{ data?: unknown[] | null; error?: { code?: string; message?: string } | null }> =>
        client.from('customer_registrations').select(cols).eq('id', reg.id).limit(1)
      let state = await readState('consent_faxed_at, register_requested_at, kb_registered_at, note')
      if (state.error && isMissingColumn(state.error)) {
        state = await readState('consent_faxed_at, register_requested_at, note')
        if (state.error && isMissingColumn(state.error)) state = await readState('consent_faxed_at, note')
      }
      if (state.error) return failed(state.error)
      const stateRow = (state.data?.[0] ?? null) as {
        consent_faxed_at?: string | null
        register_requested_at?: string | null
        kb_registered_at?: string | null
        note?: string | null
      } | null
      if (stateRow?.consent_faxed_at) {
        const faxedAt = String(stateRow.consent_faxed_at)
        // 같은 요청에 다른 보험사가 섞여 KB 등록만 이미 끝난 요청 — 다시 등록하면 중복 등록이므로 보류한다.
        if (stateRow.kb_registered_at) return { status: 'kb_registered', faxedAt }
        // 어느 PC 에서든 [저장]을 누르고 완료를 확인하지 못한 요청 — 다른 PC 에는 그 기록이 없으므로 서버 메모로 막는다.
        if (blocksRegisterResubmit(stateRow.note, stateRow.register_requested_at)) return { status: 'register_unconfirmed', faxedAt }
        // 팩스는 이미 나갔다. KB 승인이 확인돼 [KB 승인됨 · 고객등록 진행] 이 눌렸으면 동의서·팩스 없이 고객등록만 진행한다.
        if (stateRow.register_requested_at) {
          return { status: 'register_only', requestedAt: String(stateRow.register_requested_at), faxedAt }
        }
        return { status: 'faxed', faxedAt }
      }
      const { data, error } = await client
        .from('registration_pre_consents')
        .select('registration_id, signer_name, agreed_items, signature_png, signed_at')
        .eq('registration_id', reg.id)
        .limit(1)
      if (error) return failed(error)
      const row = (data as Record<string, unknown>[] | null)?.[0]
      if (!row) return { status: 'none' }
      const checked = checkPreConsentRow(row, reg.customerName)
      if (!checked.ok) return { status: 'invalid', reason: checked.reason }
      const { consent } = checked
      const note = String(stateRow?.note ?? '').trim()
      // 이 서명으로 이미 보냈을 수 있으면 사람이 확인할 때까지 멈춘다 — 재시작·다른 PC 에서도 같은 메모를 본다.
      if (blocksFaxResend(note, consent.signedAt)) return { status: 'fax_unconfirmed' }
      if (!isSignedToday(consent.signedAt, now())) return { status: 'old', signedOn: signedDayLabel(consent.signedAt) }
      const resend = parseRegistrationFaxResendNote(note)
      return {
        status: 'ok',
        consent,
        ...(note ? { note } : {}),
        ...(resend && resend.signatureMark === faxSignatureMark(consent.signedAt) ? { resendToken: resend.token } : {})
      }
    },

    /**
     * 동의서 팩스 접수 표시 — SJ 앱에 'KB 승인 대기'로 보이고, 저장된 고객 서명은 DB 트리거가 지운다.
     * DRY_RUN=true 이면 아무것도 하지 않는다.
     */
    async markConsentFaxed(registrationId: string, _insurerKey?: string): Promise<MarkResult> {
      void _insurerKey
      if (dryRun) return { ok: true, skipped: true }
      if (!client) return { ok: false, error: 'Supabase 클라이언트가 연결되지 않았습니다.' }
      const viaRpc = await callWorkerRpc('registration_worker_mark_faxed', { p_registration_id: registrationId })
      if (viaRpc.handled) {
        return viaRpc.ok
          ? { ok: true }
          : { ok: false, error: `팩스 접수 표시 실패: ${viaRpc.error ?? '바뀐 요청이 없습니다.'}` }
      }
      const { data, error } = await client
        .from('customer_registrations')
        .update({ consent_faxed_at: now().toISOString() })
        .eq('id', registrationId)
        .select('id')
      if (error) return { ok: false, error: `팩스 접수 표시 실패: ${error.message ?? '알 수 없는 오류'}` }
      return (data as unknown[] | null)?.length ? { ok: true } : { ok: false, error: '팩스 접수 표시 실패: 바뀐 요청이 없습니다.' }
    },

    /**
     * sinceIso 이후에 수신된 살아 있는 OTP 를 기다린다.
     * ⚠ 반환된 code 는 절대 로그에 찍지 않는다 — 호출자만 입력칸에 넣는다.
     */
    async waitForFreshOtp(input: WaitForFreshOtpInput): Promise<OtpResult | null> {
      if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
      const me = requireStaffId('OTP 조회')
      const start = Date.now()
      const deadline = start + Math.max(0, input.timeoutMs)
      for (;;) {
        const nowIso = now().toISOString()
        const { data, error } = await client
          .from('otp_codes')
          .select('id, staff_id, code, created_at, expires_at, insurer, sender')
          .eq('staff_id', me)
          .gte('created_at', input.sinceIso)
          .gt('expires_at', nowIso)
          .order('created_at', { ascending: false })
          .limit(10)
        if (error) {
          log?.warn(`OTP 조회 실패(재시도): ${error.message ?? '알 수 없는 오류'}`)
        } else {
          // 서버 필터(.eq('staff_id'))에 더해 응답 행도 한 번 더 거른다 — 남의 OTP 는 절대 집지 않는다.
          const mine = ((data as OtpRow[]) ?? []).filter((r) => r.staff_id == null || String(r.staff_id) === me)
          const picked = pickFreshOtp(mine, {
            sinceIso: input.sinceIso,
            now: now(),
            insurer: input.insurer
          })
          if (picked) {
            return {
              id: String(picked.id),
              code: String(picked.code).trim(),
              createdAt: String(picked.created_at),
              expiresAt: String(picked.expires_at)
            }
          }
        }
        if (Date.now() >= deadline) return null
        await sleep(Math.min(otpPollMs, Math.max(200, deadline - Date.now())))
      }
    },

    /**
     * 보험사 고객등록 동의서를 솔라피 팩스로 접수한다 (send-claim-fax 엣지 함수 경유).
     * 목적지 FAX 는 보내지 않는다 — 서버가 대상명 화이트리스트로 정한다.
     * DRY_RUN=true 이면 아무 호출도 하지 않고 skipped 로 돌아간다.
     * (이번 PR에서는 신규 보험사 autoFax:false 기본 — index.ts 의 autoFax 가드가 먼저 막는다)
     */
    async sendConsentFaxSolapi(input: SendConsentFaxInput): Promise<SendConsentFaxResult> {
      const target = String(input.target ?? '').trim() || KB_CONSENT_TARGET
      const targetDef = registrationInsurerFromTarget(target)
      const insurerName = input.insurerName?.trim() || targetDef?.name || KB_INSURER_NAME
      const fax = input.fax ?? (registrationConsentFaxForInsurer(insurerName) || undefined)
      const docType = input.docType?.trim() || KB_CONSENT_DOC_TYPE
      if (dryRun) {
        return {
          ok: true,
          skipped: true,
          reason: 'DRY_RUN',
          submissionId: null,
          fax,
          target
        }
      }
      if (!client) return { ok: false, error: 'Supabase 클라이언트가 연결되지 않았습니다.' }
      if (!input.pdfBytes || input.pdfBytes.byteLength === 0) return { ok: false, error: '보낼 동의서 PDF 가 비어 있습니다.' }

      const { userId, accessToken } = await sessionInfo()
      if (!userId) return { ok: false, error: 'SJ-OS 로그인 세션이 없습니다.' }

      // 1) 감사용 원본을 claim-fax 버킷에 보관 (best-effort — 실패해도 발송은 진행)
      const groupId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
      const path = `${userId}/${groupId}/${globalThis.crypto?.randomUUID?.() ?? Date.now()}.pdf`
      try {
        const up = await client.storage
          .from('claim-fax')
          .upload(path, input.pdfBytes, { contentType: 'application/pdf', upsert: false })
        if (up?.error) log?.warn(`동의서 원본 보관 실패(발송은 계속): ${up.error.message ?? '업로드 오류'}`)
      } catch (e) {
        log?.warn(`동의서 원본 보관 실패(발송은 계속): ${e instanceof Error ? e.message : '업로드 오류'}`)
      }

      // 2) 제출 + 대상 행 (send-claim-fax 는 이 행들과 요청을 대조한다)
      const { data: subRow, error: subErr } = await client
        .from('claim_fax_submissions')
        .insert({
          staff_id: userId,
          customer_id: input.customerId ?? null,
          customer_name: input.customerName ?? null,
          analysis_id: null,
          documents: [{ path, name: input.fileName, docType }],
          consent: true,
          note: input.note ?? `${insurerName} 고객등록 동의서`
        })
        .select('id')
        .single()
      if (subErr || !subRow?.id) {
        return { ok: false, error: `팩스 접수 저장 실패: ${subErr?.message ?? '응답 없음'}` }
      }
      const submissionId = String(subRow.id)

      // idempotency 키 — 이 발송 시도 1건을 식별한다(서버가 대상 점유·중복 차단에 쓴다).
      const requestId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`
      const baseRow = {
        submission_id: submissionId,
        insurer: target,
        fax: '',
        file_paths: [path],
        status: 'queued'
      }
      let { error: tgtErr } = await client.from('claim_fax_targets').insert({ ...baseRow, request_id: requestId })
      if (tgtErr && /request_id|column .* does not exist|could not find the '.*' column/i.test(`${tgtErr.message ?? ''} ${tgtErr.code ?? ''}`)) {
        // 20261226_claim_fax_safety_guards.sql 미적용 — request_id 컬럼 없이 넣는다(서버는 본문 requestId 로 점유).
        ;({ error: tgtErr } = await client.from('claim_fax_targets').insert(baseRow))
      }
      if (tgtErr) {
        return { ok: false, submissionId, error: `팩스 대상 저장 실패: ${tgtErr.message ?? '알 수 없는 오류'}` }
      }

      // 3) 엣지 함수 호출 — files 는 base64 그대로 패스스루
      //    confirmFaxLast4: 발송 전 팩스번호 재확인 — 서버가 정한 목적지 번호의 끝 4자리와 맞아야 발송된다
      //    (목적지 번호 전체는 보내지 않는다 — 서버가 화이트리스트로 정한다).
      const b64 = Buffer.from(input.pdfBytes).toString('base64')
      const token = accessToken ?? anonKey
      const confirmFaxLast4 = String(fax ?? '').replace(/\D/g, '').slice(-4)
      let res: Response
      try {
        res = await fetchFn(`${functionsUrl.replace(/\/+$/, '')}/send-claim-fax`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', apikey: anonKey, Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            submissionId,
            requestId,
            confirmFaxLast4,
            files: [{ path, name: input.fileName, mediaType: 'application/pdf', data: b64 }],
            targets: [{ insurer: target, filePaths: [path] }]
          })
        })
      } catch {
        // 서버에 닿았는지 알 수 없다 — 발송됐을 수도 있으니 '확인 필요(결과불명)'으로 표시한다.
        return { ok: false, submissionId, unconfirmed: true, error: 'send-claim-fax 서버에 연결할 수 없습니다(발송 결과 불명).' }
      }
      const data = (await res.json().catch(() => null)) as
        | {
            success?: boolean
            code?: string
            error?: string
            results?: { insurer: string; ok: boolean; status?: string; code?: string; error?: string }[]
          }
        | null
      if (res.status === 503 && data?.code === 'CLAIM_FAX_NOT_CONFIGURED') {
        return { ok: false, submissionId, error: data.error ?? '자동청구(팩스) 설정 전입니다.' }
      }
      if (!res.ok || !data?.success) {
        const detail = (data?.results ?? [])
          .filter((r) => !r.ok)
          .map((r) => `${r.insurer}: ${r.error ?? '실패'}`)
          .join(' / ')
        const unknown =
          data?.code === 'RESULT_UNKNOWN' ||
          (Array.isArray(data?.results) && data.results.some((r) => r.status === 'unknown' || r.code === 'RESULT_UNKNOWN'))
        return {
          ok: false,
          submissionId,
          error: String(data?.error ?? (detail || `팩스 발송 실패 (HTTP ${res.status})`)),
          results: data?.results,
          ...(unknown ? { unconfirmed: true } : {})
        }
      }
      return { ok: true, submissionId, fax, target, results: data.results }
    },

    /** 총무 메모만 저장(상태 유지). DRY_RUN=true 이면 아무것도 하지 않는다. */
    async markRegistrationNote(id: string, note: string): Promise<MarkResult> {
      return markNote(id, note)
    },

    // ── 엔팩스 팩스 대기열 (enfax_fax_queue) — 보험금 청구 [📠 엔팩스로 보내기] 건 ──────────
    /** 대기(pending) 목록 — **본인 요청만** DRY_RUN 미리보기용. 상태를 바꾸지 않는다. */
    async listPendingEnfaxQueue(kind: EnfaxQueueKind, limit = 5): Promise<EnfaxQueueItem[]> {
      if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
      const me = requireStaffId('엔팩스 대기열 조회')
      const { data, error } = await client
        .from('enfax_fax_queue')
        .select('*')
        .eq('kind', kind)
        .eq('status', 'pending')
        .eq('requested_by', me)
        .order('created_at', { ascending: true })
        .limit(Math.max(1, Math.min(20, Number(limit) || 5)))
      if (error) throw new Error(`엔팩스 대기열 조회 실패: ${error.message ?? '알 수 없는 오류'}`)
      return ((data as Record<string, unknown>[]) ?? [])
        .map(mapEnfaxQueueRow)
        .filter((it) => it.requestedBy == null || it.requestedBy === me)
    },

    /** pending 1건을 원자적으로 processing 선점(DB 함수 enfax_fax_queue_claim). 없으면 null. */
    async claimEnfaxQueue(kind: EnfaxQueueKind, workerName: string): Promise<EnfaxQueueItem | null> {
      if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
      if (typeof client.rpc !== 'function') throw new Error('Supabase rpc 를 사용할 수 없습니다.')
      const { data, error } = await client.rpc('enfax_fax_queue_claim', {
        p_kind: kind,
        p_worker: String(workerName ?? '').trim() || 'worker'
      })
      if (error) {
        if (String(error.code ?? '') === '42501') {
          throw new Error('이 SJ 계정은 엔팩스 대기열을 가져갈 권한이 없습니다(재직 직원 계정으로 로그인 필요)')
        }
        if (String(error.code ?? '') === '42P01' || /enfax_fax_queue_claim/.test(String(error.message ?? ''))) {
          throw new Error('엔팩스 대기열 함수가 없습니다 — 20261224_enfax_fax_queue.sql 을 먼저 실행해 주세요.')
        }
        throw new Error(`엔팩스 대기열 선점 실패: ${error.message ?? '알 수 없는 오류'}`)
      }
      const row = Array.isArray(data) ? data[0] : data
      return row ? mapEnfaxQueueRow(row as Record<string, unknown>) : null
    },

    /** 비공개 Storage(claim-fax 버킷)에서 청구서 PDF 내려받기 — 없으면 null (오류는 던진다). */
    async downloadEnfaxQueueFile(filePath: string): Promise<Uint8Array | null> {
      if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
      const path = String(filePath ?? '').trim()
      if (!path) return null
      const bucket = client.storage.from('claim-fax')
      if (typeof bucket?.download !== 'function') throw new Error('Storage download 를 사용할 수 없습니다.')
      const { data, error } = await bucket.download(path)
      if (error || !data) return null
      if (data instanceof Uint8Array) return data
      if (typeof data.arrayBuffer === 'function') return new Uint8Array(await data.arrayBuffer())
      if (data instanceof ArrayBuffer) return new Uint8Array(data)
      return null
    },

    /** processing 행을 sent / failed / canceled 로 마감(DB 함수 enfax_fax_queue_finish). */
    async finishEnfaxQueue(id: string, status: EnfaxQueueFinishStatus, resultNote: string): Promise<boolean> {
      if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
      if (typeof client.rpc !== 'function') throw new Error('Supabase rpc 를 사용할 수 없습니다.')
      const { data, error } = await client.rpc('enfax_fax_queue_finish', {
        p_id: id,
        p_status: status,
        p_result_note: String(resultNote ?? '').slice(0, 500)
      })
      if (error) {
        if (String(error.code ?? '') === '42501') {
          throw new Error('이 SJ 계정은 엔팩스 대기열 상태를 바꿀 권한이 없습니다(요청한 본인 또는 대표·관리자·총무 계정 필요)')
        }
        throw new Error(`엔팩스 대기열 상태 저장 실패: ${error.message ?? '알 수 없는 오류'}`)
      }
      const rows = Array.isArray(data) ? data : data ? [data] : []
      return rows.length > 0
    },

    /**
     * 엔팩스 인증번호 문자 릴레이 — 이 직원 계정 앞으로 온 최신 인증번호 1건을 **1회만** 꺼낸다.
     * (DB 함수 claim_latest_enfax_otp — 만료 정리 후 최신 pending 1건을 consumed + code NULL로 바꾸고 값을 돌려준다.)
     *  - DRY_RUN 이면 꺼내지 않는다(연습 중에 실제 인증번호를 버리지 않게).
     *  - 함수(SQL) 미적용·권한 없음은 unavailable:true 로 돌려 한 번만 경고하고 수동 대기로 돌아간다.
     *  - 돌려준 값은 로그에 남기지 않는다(호출한 쪽에서 Logger.secret 으로 가린다).
     */
    async latestEnfaxOtpSms(): Promise<EnfaxOtpSms | null> {
      if (dryRun || !client || !staffId) return null
      const { data, error } = await client
        .from('otp_codes')
        .select('staff_id, code, created_at, raw')
        .eq('staff_id', staffId)
        .order('created_at', { ascending: false })
        .limit(10)
      if (error) throw new Error(error.message ?? 'OTP 조회 실패')
      for (const row of (data ?? []) as { staff_id?: unknown; created_at?: unknown; raw?: unknown }[]) {
        if (String(row.staff_id ?? '') !== staffId) continue
        // 문자에 '엔팩스'가 있고 인증번호가 읽히는 것만 — KB 등 다른 번호를 넣지 않는다.
        const code = extractEnfaxOtp(row.raw)
        if (code && row.created_at) return { code, createdAt: String(row.created_at) }
      }
      return null
    },

    /** 고객등록 창의 다음 입력을 AI 에게 묻는다. 고객 정보 대신 이름표만 보낸다(formAgent). */
    async askFormAgent(request: FormAgentRequest): ReturnType<FormHelper['decideForm']> {
      const r = await askWorkerAgent(request)
      if (!r.ok) return r
      const d = r.decision
      const actions: FormDecision['action'][] = ['fill', 'search', 'select', 'click', 'wait', 'done', 'person']
      return {
        ok: true,
        decision: {
          action: actions.find((a) => a === d.action) ?? 'person',
          ref: Number(d.ref) || 0,
          value: String(d.value ?? '').slice(0, 40),
          reason: String(d.reason ?? '')
        }
      }
    },

    /** 막힌 화면에서 다음 행동을 AI 에게 묻는다. 보내는 내용은 screenAgent 가 이미 가린 글자뿐이다. */
    async askScreenAgent(request: ScreenAgentRequest): ReturnType<ScreenHelper['decide']> {
      const r = await askWorkerAgent(request)
      if (!r.ok) return r
      const d = r.decision
      const action: ScreenDecision['action'] = d.action === 'click' || d.action === 'wait' ? d.action : 'person'
      return { ok: true, decision: { action, ref: Number(d.ref) || 0, reason: String(d.reason ?? '') } }
    },

    async claimLatestEnfaxOtp(): Promise<EnfaxOtpClaim> {
      if (dryRun) return { ok: true, code: null, createdAt: null }
      if (!client || typeof client.rpc !== 'function') {
        return { ok: false, code: null, createdAt: null, unavailable: true, error: 'Supabase rpc 를 사용할 수 없습니다.' }
      }
      if (!staffId) {
        return {
          ok: false,
          code: null,
          createdAt: null,
          unavailable: true,
          error: '로그인한 직원 ID를 확인할 수 없습니다 — SJ-OS 직원 계정으로 로그인해야 합니다.'
        }
      }
      const { data, error } = await client.rpc('claim_latest_enfax_otp', { p_staff_id: staffId })
      if (error) {
        const code = String(error.code ?? '')
        const message = String(error.message ?? '')
        if (
          code === '42P01' ||
          code === '42883' ||
          code === 'PGRST202' ||
          /claim_latest_enfax_otp|could not find the function|does not exist/i.test(message)
        ) {
          return {
            ok: false,
            code: null,
            createdAt: null,
            unavailable: true,
            error: 'OTP 릴레이 함수가 아직 없습니다 — 20261228_enfax_otp_relay.sql 을 먼저 실행해 주세요.'
          }
        }
        if (code === '42501') {
          return {
            ok: false,
            code: null,
            createdAt: null,
            unavailable: true,
            error: '이 SJ 계정으로는 인증번호를 꺼낼 수 없습니다(재직 직원 계정으로 로그인 필요).'
          }
        }
        return { ok: false, code: null, createdAt: null, error: message || '인증번호를 읽지 못했습니다.' }
      }
      const row = (Array.isArray(data) ? data[0] : data) as { code?: unknown; created_at?: unknown } | null | undefined
      if (!row) return { ok: true, code: null, createdAt: null }
      const value = String(row.code ?? '').trim()
      return { ok: true, code: value || null, createdAt: row.created_at ? String(row.created_at) : null }
    },

    // ── PC 워커 문자 릴레이 대기열 (sms_outbox_queue) — 엣지가 넘긴 문자를 대신 보낸다 ──────────
    /** pending 1건을 원자적으로 sending 선점(DB 함수 claim_next_sms_outbox). 없으면 null. */
    async claimNextSmsOutbox(workerName: string): Promise<SmsOutboxItem | null> {
      if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
      if (typeof client.rpc !== 'function') throw new Error('Supabase rpc 를 사용할 수 없습니다.')
      const { data, error } = await client.rpc('claim_next_sms_outbox', {
        p_worker: String(workerName ?? '').trim() || 'worker'
      })
      if (error) {
        const code = String(error.code ?? '')
        if (code === '42501') {
          throw new Error('이 SJ 계정은 문자 대기열을 가져갈 권한이 없습니다(재직 직원 계정으로 로그인 필요)')
        }
        if (code === '42P01' || code === 'PGRST202' || /claim_next_sms_outbox|could not find the function/i.test(String(error.message ?? ''))) {
          throw new Error('문자 대기열 함수가 없습니다 — 20261227_sms_outbox_queue.sql 을 먼저 실행해 주세요.')
        }
        throw new Error(`문자 대기열 선점 실패: ${error.message ?? '알 수 없는 오류'}`)
      }
      const row = Array.isArray(data) ? data[0] : data
      return row ? mapSmsOutboxRow(row as Record<string, unknown>) : null
    },

    /** sending 행을 sent/failed 로 마감(DB 함수 finish_sms_outbox — 원문 번호 NULL + sent 면 사용량 원장 1행). */
    async finishSmsOutbox(input: SmsOutboxFinishInput): Promise<boolean> {
      if (!client) throw new Error('Supabase 클라이언트가 연결되지 않았습니다.')
      if (typeof client.rpc !== 'function') throw new Error('Supabase rpc 를 사용할 수 없습니다.')
      const { data, error } = await client.rpc('finish_sms_outbox', {
        p_id: input.id,
        p_status: input.status,
        p_provider_message_id: input.providerMessageId ? String(input.providerMessageId).slice(0, 128) : null,
        p_error_message: input.errorMessage ? String(input.errorMessage).slice(0, 300) : null,
        p_sms_unit_cost: input.smsUnitCost ?? 20,
        p_lms_unit_cost: input.lmsUnitCost ?? 50
      })
      if (error) {
        if (String(error.code ?? '') === '42501') {
          throw new Error('이 SJ 계정은 문자 대기열 상태를 바꿀 권한이 없습니다.')
        }
        throw new Error(`문자 대기열 상태 저장 실패: ${error.message ?? '알 수 없는 오류'}`)
      }
      const rows = Array.isArray(data) ? data : data ? [data] : []
      return rows.length > 0
    },

    /**
     * 등록 성공 시 완료 처리. DRY_RUN=true 이면 아무것도 하지 않는다.
     * - 지정 보험사(key) 외 다른 보험사가 같은 요청에 섞여 있으면 이 요청 전체를 '완료'로 바꾸지 않는다.
     *   대신 이 보험사만 등록 완료로 기록(kb_registered_at · 고객 보험사 병합 · 진행 요청 해제)해
     *   워커를 다시 켜도 같은 고객을 중복 등록하지 않게 한다(20261225 …_partial 마이그레이션의 RPC).
     *   그 RPC 가 없는 DB 에서는 예전처럼 완료 메모만 남긴다.
     */
    async markRegistrationDone(reg: KbRegistration, note?: string, insurerKey = 'kb손해'): Promise<MarkResult> {
      if (dryRun) return { ok: true, skipped: true }
      if (!client) return { ok: false, error: 'Supabase 클라이언트가 연결되지 않았습니다.' }
      const def = registrationInsurerDef(insurerKey)
      const key = def?.key || normalizeInsurerName(insurerKey) || String(insurerKey)
      const insurerName = def?.name ?? String(insurerKey)
      const tag = registrationInsurerTag(key) || insurerName
      const others = otherInsurersInRegistration(reg.insurers, key)
      if (others.length > 0) {
        const memo = `[${tag}자동화] ${insurerName} 등록 완료 — 단, 같은 요청의 다른 보험사(${others.join(', ')})는 별도 처리 필요`
        // 이 보험사만 완료 표시 — 요청은 남은 보험사 때문에 '대기' 그대로, 재실행 시 중복 등록 방지.
        const partial = await callWorkerRpc('registration_worker_mark_partial_done', {
          p_registration_id: reg.id,
          p_note: memo,
          p_insurer_name: insurerName
        })
        if (partial.handled) {
          return partial.ok
            ? { ok: true, rowDone: false, otherInsurers: others }
            : {
                ok: false,
                rowDone: false,
                otherInsurers: others,
                error: `부분 완료 처리 실패: ${partial.error ?? '바뀐 요청이 없습니다.'}`
              }
        }
        const r = await markNote(reg.id, memo)
        return { ...r, rowDone: false, otherInsurers: others }
      }
      // 1순위: SECURITY DEFINER RPC — 서버가 "그 요청의 staff_id 본인 또는 대표·관리자·총무"인지 확인하고
      //         상태 완료 + 고객 보험사 병합을 한 번에 한다(일반 회원 계정도 자기 요청이면 성공).
      const viaRpc = await callWorkerRpc('registration_worker_mark_done', {
        p_registration_id: reg.id,
        p_note: note?.trim() ? note.trim() : null,
        p_insurer_name: insurerName
      })
      if (viaRpc.handled) {
        return viaRpc.ok
          ? { ok: true, rowDone: true }
          : { ok: false, error: `완료 처리 실패: ${viaRpc.error ?? '바뀐 요청이 없습니다.'}` }
      }
      // 마이그레이션 전 — 기존 표 UPDATE(대표·관리자·총무만 RLS 로 성공). 0행이면 조용한 성공 대신 실패.
      const { userId } = await sessionInfo()
      if (reg.customerId) {
        const { data: cust, error: cReadErr } = await client
          .from('customers')
          .select('registered_insurers')
          .eq('id', reg.customerId)
          .maybeSingle()
        if (cReadErr) return { ok: false, error: `고객 보험사 조회 실패: ${cReadErr.message ?? '알 수 없는 오류'}` }
        const existing: string[] = Array.isArray(cust?.registered_insurers) ? cust.registered_insurers : []
        const merged = [...new Set([...existing, insurerName])]
        const { data: cUpdated, error: cErr } = await client
          .from('customers')
          .update({ registered_insurers: merged, updated_at: now().toISOString() })
          .eq('id', reg.customerId)
          .select('id')
        if (cErr) return { ok: false, error: `고객 보험사 반영 실패: ${cErr.message ?? '알 수 없는 오류'}` }
        if (!Array.isArray(cUpdated) || cUpdated.length === 0) {
          return { ok: false, error: '고객 보험사 반영 실패: 바뀐 고객이 없습니다(본인 고객이 아니거나 권한이 없습니다).' }
        }
      }
      const { data: rUpdated, error } = await client
        .from('customer_registrations')
        .update({
          status: 'done',
          ...(note?.trim() ? { note: note.trim() } : {}),
          processed_at: now().toISOString(),
          processed_by: userId
        })
        .eq('id', reg.id)
        .select('id')
      if (error) return { ok: false, error: `완료 처리 실패: ${error.message ?? '알 수 없는 오류'}` }
      if (!Array.isArray(rUpdated) || rUpdated.length === 0) {
        return { ok: false, error: '완료 처리 실패: 바뀐 요청이 없습니다(본인 요청이 아니거나 권한이 없습니다).' }
      }
      return { ok: true, rowDone: true }
    }
  }
}

export type SjClient = ReturnType<typeof createSjClient>

export type StaffCredentials = { phone: string; password: string } | { email: string; password: string }

/** SJ-OS 로그인 값 — 앱 로그인 화면과 같은 규칙으로 휴대폰 번호(+8210…)를 만든다. 휴대폰이 이메일보다 우선. */
export function buildStaffCredentials(input: {
  staffPhone?: string
  staffEmail?: string
  staffPassword: string
}): StaffCredentials {
  const password = input.staffPassword
  if (input.staffPhone && password) {
    const phone = normalizeKoreanPhoneNumber(input.staffPhone)
    if (!phone.ok || !phone.value) {
      throw new Error('.env 의 SJ_STAFF_PHONE 형식이 올바르지 않습니다. 010 으로 시작하는 휴대폰 번호를 넣어 주세요.')
    }
    return { phone: phone.value, password }
  }
  if (input.staffEmail && password) return { email: input.staffEmail, password }
  throw new Error('SJ_STAFF_PHONE / SJ_STAFF_PASSWORD 가 .env 에 없습니다. SJ-OS 계정으로 로그인해야 합니다.')
}

/**
 * SJ-OS 로그인 실패 원인 안내. gate 는 앱 로그인 화면이 쓰는 phone_login_gate 결과
 * (not-registered · inactive · needs-setup · attempt), 확인하지 못했으면 null.
 * ⚠ 번호·암호 값은 넣지 않는다. ('비밀번호 …' 는 로그 마스킹에 걸려 문장이 깨지므로 '암호'로 적는다.)
 */
export function explainStaffLoginFailure(gate: string | null, password: string): string {
  if (gate === 'not-registered') return 'SJ_STAFF_PHONE 번호가 SJ-OS 에 등록되어 있지 않습니다. 앱에 로그인할 때 쓰는 번호인지 확인해 주세요.'
  if (gate === 'inactive') return 'SJ_STAFF_PHONE 번호는 SJ-OS 에서 비활성 상태인 계정입니다. 관리자에게 문의해 주세요.'
  if (gate === 'needs-setup') return 'SJ_STAFF_PHONE 번호는 아직 SJ-OS 암호를 만들지 않았거나 재설정 중입니다. 앱에서 암호를 먼저 만들어 주세요.'
  if (gate !== 'attempt') return '로그인 번호 또는 암호가 맞지 않습니다.'
  const followsPolicy = password.length >= 8 && /[A-Za-z]/.test(password) && /\d/.test(password)
  return (
    '번호는 SJ-OS 에 등록되어 있습니다. .env 의 SJ-OS 암호가 앱 로그인 암호와 다릅니다.' +
    (followsPolicy ? '' : ' (입력된 값이 SJ-OS 암호 규칙인 영문+숫자 8자 이상이 아닙니다 — 다른 암호를 넣었을 수 있습니다.)') +
    (/\s|#/.test(password) ? ' (입력된 값에 공백이나 # 이 들어 있습니다 — 값 뒤에 설명을 붙였다면 지워 주세요.)' : '')
  )
}

/** Supabase JS 로 실제 클라이언트를 만든다 (동적 import — 테스트 번들에서 supabase-js 가 필요 없게). */
export async function connectSjClient(opts: {
  supabaseUrl: string
  supabaseAnonKey: string
  staffPhone?: string
  staffEmail?: string
  staffPassword: string
  dryRun: boolean
  functionsUrl?: string
  logger?: Pick<Logger, 'info' | 'warn' | 'error'>
  otpPollMs?: number
  login?: boolean
}): Promise<{ sj: SjClient; userId: string | null; accessToken: string | null; coverage: CoverageAnalysisStore | null }> {
  const mod: any = await import('@supabase/supabase-js')
  const client = mod.createClient(opts.supabaseUrl, opts.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  })
  let userId: string | null = null
  let accessToken: string | null = null
  if (opts.login !== false) {
    const credentials = buildStaffCredentials(opts)
    const { data, error } = await client.auth.signInWithPassword(credentials)
    if (error || !data?.session) {
      let hint = ''
      if ('phone' in credentials && error?.message === 'Invalid login credentials') {
        const gate = await client.rpc('phone_login_gate', { p_phone: credentials.phone }).then(
          (r: { data?: unknown; error?: unknown }) => (r.error ? null : String(r.data ?? '')),
          () => null
        )
        hint = ` — ${explainStaffLoginFailure(gate, credentials.password)}`
      }
      throw new Error(`SJ-OS 로그인 실패: ${error?.message ?? '세션 없음'}${hint}`)
    }
    userId = data.session.user?.id ?? null
    accessToken = data.session.access_token ?? null
  }
  const functionsUrl = opts.functionsUrl ?? `${opts.supabaseUrl.replace(/\/+$/, '')}/functions/v1`
  const sj = createSjClient({
    client: client as SupabaseLike,
    dryRun: opts.dryRun,
    staffId: userId,
    functionsUrl,
    anonKey: opts.supabaseAnonKey,
    otpPollMs: opts.otpPollMs,
    logger: opts.logger
  })
  const coverage = userId
    ? createCoverageAnalysisStore({ client: client as SupabaseLike, staffId: userId, functionsUrl, anonKey: opts.supabaseAnonKey })
    : null
  return { sj, userId, accessToken, coverage }
}

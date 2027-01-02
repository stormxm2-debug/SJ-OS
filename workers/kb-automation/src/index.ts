import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { normalizeInsurerName } from '../../../src/shared/insurance/insurerName'
import { COVERAGE_ANALYSIS_FEATURE } from '../../../src/shared/insurance/coverageAnalysisJob'
import { registrationInsurerTag } from '../../../src/shared/insurance/registrationInsurerRegistry'
import { registrationConsentFaxForInsurer } from '../../../src/shared/insurance/registrationConsentFax'
import {
  buildRegistrationFaxFailureNote,
  faxSignatureMark,
  humanRegistrationMemo,
  withPreviousMemo
} from '../../../src/shared/insurance/registrationFaxNote'
import { consentSlotsForCustomer } from '../../../src/renderer/src/services/insurance-claim/registrationConsentDefaults'
import { isSignedToday, isUnder14, type PreConsent } from '../../../src/renderer/src/services/insurance-claim/registrationPreConsent'
import { describeConfig, loadConfig, loadDotEnvFile, type WorkerConfig } from './config'
import { describeInsurer, enabledInsurers, InsurersConfigInvalidError, type InsurerRuntimeConfig } from './insurerConfig'
import { checkChildConsentLayout } from './consentLayout'
import { createLogger, maskName, maskSensitive, type Logger } from './logger'
import {
  connectSjClient,
  consentHoldReason,
  isOnHold,
  type KbRegistration,
  type MarkResult,
  type PreConsentLookup,
  type SjClient
} from './sjClient'
import {
  dryRunOnlyMessage,
  isLiveRunBlocked,
  isRegisterOnlyRun,
  KbFlowInvalidError,
  KbFlowMissingError,
  loadRegistrationFlow,
  type RegistrationFlow
} from './kbFlow'
import { briefScreenError } from './kbClick'
import { closeBrowserSession, isBrowserSessionOpen, runRegistrationSession, type KbSessionResult } from './kbRunner'
import { findSavedConsentPdf } from './savedConsent'
import { stampConsentPdfFile, type StampConsentResult } from './pdfStamp'
import { sendConsentFaxIfEnabled } from './faxGate'
import { createEnfaxSmsRelay, type EnfaxOtpRelay } from './enfaxOtpRelay'
import type { FormHelper } from './formAgent'
import { createSelfUpdater, SELF_UPDATE_EXIT_CODE } from './selfUpdate'
import type { ScreenHelper } from './screenAgent'
import { createFaxAttemptStore, type FaxAttemptStore } from './faxAttempts'
import {
  AUTO_REGISTER_DEFAULT_BACKOFF_SEC,
  AUTO_REGISTER_DEFAULT_MAX_WAIT_MIN,
  autoRegisterDoneMemo,
  autoRegisterExhaustedMemo,
  autoRegisterOtpRetryMemo,
  autoRegisterPendingMemo,
  autoRegisterUnconfirmedMemo,
  createAutoRegisterTracker,
  formatHHmm,
  isConsentPendingFailure,
  isOtpTimeoutFailure,
  isPortalNotOpenedFailure,
  isSubmitUnconfirmedFailure,
  portalRetryMemo,
  type AutoRegisterTracker
} from './autoRegister'
import {
  runEnfaxClaimQueueOnce,
  type EnfaxQueueFinishStatus,
  type EnfaxQueueGateway,
  type EnfaxQueueItem,
  type EnfaxQueueKind
} from './enfaxQueueWorker'
import {
  runSmsOutboxOnce,
  smsOutboxRelayConfigFromEnv,
  SMS_OUTBOX_POLL_INTERVAL_MS,
  type SmsOutboxGateway,
  type SmsOutboxRelayConfig
} from './smsOutboxWorker'
import { createWorkerLease, type WorkerLease } from './workerLease'
import { analysisFlowFileName, loadAnalysisFlow, type AnalysisFlow } from './analysisFlow'
import { createCoverageAnalysis, type CoverageAnalysis } from './coverageAnalysis'
import type { CoverageAnalysisStore } from './coverageAnalysisStore'

/**
 * 멀티 보험사 고객등록 자동화 워커 — 메인 루프.
 *
 *   SJ-OS customer_registrations(status='requested') 중 보험사별 대기 + SJ 앱에서 고객 서명을 받은 건 감지
 *   → otp_codes 에서 실시간 OTP 읽기
 *   → 보험사 포털 로그인(저장 세션/ID·비번) · OTP 입력
 *   → 동의서 PDF 출력 → 그 고객의 동의 항목·서명·서명한 날짜 자동 채움(보험사별 슬롯)
 *   → out/{보험사명}고객등록동의서_{이름}_{ts}.pdf 저장
 *   → (KB_FAX_MODE=solapi·enfax 이고 autoFax: true && DRY_RUN=false 일 때만) 솔라피 또는 엔팩스(PC 크롬)로 팩스 발송 → '승인 대기' 표시
 *   → (KB_AUTO_REGISTER_AFTER_FAX=true 기본) 팩스 접수 뒤 승인 대기 요청을 즉시(0초) → 승인 대기면 90초 → 2분 → 5분 → 10분 … 백오프로 다시 확인해
 *     KB 승인이 확인되면 registerOnly 흐름(동의서 PDF·팩스 생략)으로 고객등록 → 완료 처리까지 사람 버튼 없이 이어서 실행(원패스 자동 고객등록)
 *   → 같은 확인 주기 안에 enfax_fax_queue 대기열(보험금 청구 · kind='claim')도 하나씩 꺼내 엔팩스로 발송(KB_FAX_MODE=enfax 일 때만)
 *
 * **회원별 격리** — 워커는 로그인한 직원(본인) 계정의 요청·OTP 만 처리한다. 각 회원이 자기 SJ 계정 +
 * 자기 보험사 계정 + 자기 엔팩스 계정으로 자기 PC 에서 돌려야 한다(다른 회원 요청을 내 계정으로 처리하지 않음).
 *
 * 처리 대상은 `insurers.config.json` 의 enabled 보험사(파일이 없으면 기존 .env KB_* + kb-flow.json
 * 으로 KB손해보험 1항목 자동 합성 — 하위 호환).
 * `autoFax` 기본값은 false · KB_FAX_MODE 기본값은 none — 신규 보험사는 동의서 PDF 파일 저장까지.
 *
 * 실행: node dist/index.js --watch | --once [--dry-run] [--register-only] [--verbose]
 *
 * --register-only (또는 kb-flow.json 의 "registerOnly": true) — 팩스 승인 뒤 고객등록만:
 *   동의서 PDF·팩스 발송을 생략하고 login → otp → openCustomerRegister → fillCustomer →
 *   (사람 확인 Enter — REGISTER_CONFIRM_BEFORE_SUBMIT=true 기본) → submit 만 실행한다.
 *   SJ 앱에서 [KB 승인됨 · 고객등록 진행] 을 눌러 register_requested_at 이 기록된 요청만 진행한다.
 *   단, KB_AUTO_REGISTER_AFTER_FAX=true(기본)이고 autoRegister=true 로 넘어온 시도는
 *   팩스 접수(승인 대기) 요청도 스케줄러가 승인 확인 후 자동으로 고객등록까지 진행한다.
 */

interface CliArgs {
  mode: 'watch' | 'once'
  dryRunFlag: boolean
  registerOnlyFlag: boolean
  verbose: boolean
}

function parseCliArgs(argv: string[]): CliArgs {
  const dryRunFlag = argv.includes('--dry-run')
  const registerOnlyFlag = argv.includes('--register-only')
  const verbose = argv.includes('--verbose') || argv.includes('-v')
  const once = argv.includes('--once')
  const watch = argv.includes('--watch')
  return { mode: once && !watch ? 'once' : 'watch', dryRunFlag, registerOnlyFlag, verbose }
}

function timestampForFile(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function sanitizeFilenamePart(raw: string | null | undefined, fallback = '고객'): string {
  const s = String(raw ?? '')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .slice(0, 30)
  return s || fallback
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

interface RunnableInsurer {
  insurer: InsurerRuntimeConfig
  flow: RegistrationFlow
  flowFileName: string
}

interface WorkerContext {
  cfg: WorkerConfig
  logger: Logger
  sj: SjClient
  /** 겹침 방지 — 두 대가 켜져 있어도 한 대만 일한다 */
  lease: WorkerLease
  /** 엔팩스 팩스 대기열(보험금 청구) — PC 크롬으로 발송 */
  queue: EnfaxQueueGateway
  /** 엔팩스 OTP 릴레이(보안로그인 인증번호 자동 입력) — KB_FAX_MODE=enfax 이고 기본 ON, 없으면 null */
  enfaxOtpRelay?: EnfaxOtpRelay | null
  /** 막힌 화면을 AI 에게 물어보는 입구 — 꺼져 있으면 null */
  screenHelper?: ScreenHelper | null
  /** 고객등록 창이 막히면 빈칸을 채워 주는 AI — 꺼져 있으면 null */
  formHelper?: FormHelper | null
  /** PC 워커 문자 릴레이(솔라피) — .env 에 SOLAPI_API_KEY·SECRET·SENDER_PHONE 이 모두 있을 때만(없으면 null) */
  smsRelay?: { cfg: SmsOutboxRelayConfig; gateway: SmsOutboxGateway } | null
  /** 이번 실행에서 돌릴 활성 보험사 + 로드한 flow */
  targets: RunnableInsurer[]
  /** 최종 제출 직전 사람 확인 — 기본은 cmd 창에서 Enter 대기. 테스트에서 바꿔 끼운다. */
  confirmSubmit?: () => Promise<boolean>
  /** 팩스 접수 뒤 자동 고객등록 재시도 스케줄러 (로컬 상태 파일 · buildContext 에서 만든다) */
  autoRegister?: AutoRegisterTracker
  /** 이 PC 의 동의서 팩스 '보내는 중' 기록 — 재시작 뒤 같은 팩스를 또 보내지 않는다 */
  faxAttempts?: FaxAttemptStore
  /** 보험사 화면이 열리지 않아 잠시 뒤 다시 할 동의서 단계 요청 */
  portalRetries?: Map<string, { attempts: number; nextAtMs: number }>
  /** KB 보장분석 자동 받기 — 화면 순서 파일(flows/kb-analysis.flow.json)이 있을 때만(없으면 null) */
  coverage?: CoverageAnalysis | null
  /** 테스트용 현재 시각 주입 */
  now?: () => Date
}

/** 보험사 화면이 열리지 않을 때 동의서 단계를 다시 하는 간격(초) — 다 쓰면 멈추고 메모로 알린다. */
const PORTAL_RETRY_DELAYS_SEC = [90, 180, 300, 600, 1200]

/** SjClient 의 대기열 함수를 enfaxQueueWorker 가 쓰는 입구로 묶는다. */
function enfaxQueueGatewayFrom(sj: SjClient): EnfaxQueueGateway {
  return {
    listPending: (kind: EnfaxQueueKind, limit: number): Promise<EnfaxQueueItem[]> => sj.listPendingEnfaxQueue(kind, limit),
    claimNext: (kind: EnfaxQueueKind, workerName: string): Promise<EnfaxQueueItem | null> => sj.claimEnfaxQueue(kind, workerName),
    downloadFile: (filePath: string): Promise<Uint8Array | null> => sj.downloadEnfaxQueueFile(filePath),
    finish: (id: string, status: EnfaxQueueFinishStatus, resultNote: string): Promise<boolean> =>
      sj.finishEnfaxQueue(id, status, resultNote)
  }
}

/** SjClient 의 문자 대기열 함수를 smsOutboxWorker 가 쓰는 입구로 묶는다. */
function smsOutboxGatewayFrom(sj: SjClient): SmsOutboxGateway {
  return {
    claimNext: (workerName: string) => sj.claimNextSmsOutbox(workerName),
    finish: (input) => sj.finishSmsOutbox(input)
  }
}

interface ProcessSummary {
  at: string
  dryRun: boolean
  insurerKey: string
  insurerName: string
  target: string
  autoFax: boolean
  /** 팩스 승인 후 고객등록만(registerOnly) 실행이었는지 */
  registerOnly?: boolean
  /** 팩스 접수 후 자동 고객등록(원패스) 시도였는지 */
  autoRegister?: boolean
  /** 자동 고객등록 몇 회차 시도였는지 (1부터) */
  autoAttempt?: number
  /** KB 동의 승인이 아직 전이라 재시도 대상으로 돌려보냈는지 */
  pendingConsent?: boolean
  /** 표시용 FAX (KB 공개 동의서 인쇄값이 아니면 null) */
  faxTarget: string | null
  registrationId: string
  stepsDone: string[]
  filledFields: string[]
  missingValueFields: string[]
  notFoundSelectors: string[]
  pdfPath?: string
  /** 동의서를 만든 서명의 확인번호(faxSignatureMark) — 저장된 파일을 다시 쓸 때 같은 서명인지 확인한다 */
  consentMark?: string
  /** 새로 만들지 않고 저장된 동의서로 팩스만 진행했는지 */
  reusedPdf?: boolean
  stamp?: {
    outputPath: string
    pageCount: number
    counts: StampConsentResult['counts']
    dateValues: StampConsentResult['dateValues']
    signatureIncluded: boolean
  }
  submitted: boolean
  submitSkipped: boolean
  faxStatus:
    | 'skipped_dry_run'
    | 'skipped_register_only'
    | 'skipped_auto_fax_off'
    | 'skipped_mode_none'
    | 'skipped_no_fax_target'
    | 'skipped_other_pc'
    | 'skipped_already_sent'
    | 'sent'
    | 'failed'
    | 'not_attempted'
  rowDone?: boolean
  error?: string
}

/** 표시용 공식 동의서 인쇄값 — 공식 접수 FAX 를 확인한 보험사만, 미확인은 ''. */
function displayFaxFor(insurer: Pick<InsurerRuntimeConfig, 'key' | 'name'>): string {
  return registrationConsentFaxForInsurer(insurer.name) || ''
}

function automationTagFor(insurer: Pick<InsurerRuntimeConfig, 'key' | 'name'>): string {
  return registrationInsurerTag(insurer.key) || insurer.name
}

function compositeKey(insurerKey: string, registrationId: string, phase: 'consent' | 'register' | 'auto' | 'auto-hold' = 'consent'): string {
  return `${insurerKey}:${registrationId}:${phase}`
}

/** 한 건 처리 결과 — 자동 고객등록 스케줄러(runOnce)가 다음 상태를 정하는 데 쓴다. */
export type ProcessOutcome =
  | { kind: 'done'; rowDone?: boolean }
  | { kind: 'consent_faxed' }
  | { kind: 'pending_consent'; message: string }
  /** 인증번호가 늦어 이번 시도만 못 함 — 자동 고객등록은 백오프로 다시 시도한다 */
  | { kind: 'otp_timeout'; message: string }
  /** 보험사 화면이 열리지 않아 아무것도 하지 못함 — 잠시 뒤 처음부터 다시 한다 */
  | { kind: 'portal_not_opened'; message: string; what?: string }
  /** submitUnconfirmed: 최종 제출은 눌렀지만 완료를 확인하지 못함(이미 등록됐을 수 있음) */
  | { kind: 'failed'; message: string; submitUnconfirmed?: boolean; screenReason?: string }
  | { kind: 'skipped'; reason: string }

export interface ProcessRegistrationOptions {
  /** 팩스 접수 후 자동 고객등록(원패스) 시도 — 동의서 PDF·팩스를 건너뛰는 registerOnly 로 돌린다 */
  autoRegister?: boolean
  /** 몇 회차 자동 시도인지 (1부터 · 로그·요약용) */
  autoAttempt?: number
  /** 사용자가 [KB 승인됨 · 고객등록 진행] 으로 요청한 수동 시도인지 */
  autoManual?: boolean
  /** 연습 — 저장·팩스 없이 끝까지 해 보고 화면 보고만 남긴다(cfg.dryRun=true 와 함께) */
  practice?: boolean
}

/** 저장이 잠깐 실패해도 바로 포기하지 않는다(최대 3번) — 팩스 결과 표시가 빠지면 중복 발송으로 이어진다. */
async function saveMark(run: () => Promise<MarkResult>): Promise<MarkResult> {
  let last: MarkResult = { ok: false, error: '저장하지 못했습니다.' }
  for (const waitMs of [0, 500, 1500]) {
    if (waitMs) await sleep(waitMs)
    last = await run().catch((e): MarkResult => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))
    if (last.ok) return last
  }
  return last
}

async function processRegistration(
  ctx: WorkerContext,
  runnable: RunnableInsurer,
  reg: KbRegistration,
  lookup: PreConsentLookup,
  writeSummary: (s: ProcessSummary) => void,
  opts: ProcessRegistrationOptions = {}
): Promise<ProcessOutcome> {
  const { cfg, logger, sj } = ctx
  const { insurer, flow, flowFileName } = runnable
  const tag = automationTagFor(insurer)
  const displayFax = displayFaxFor(insurer)
  const slots = insurer.slots ?? []
  const autoRegister = opts.autoRegister === true
  const faxedAt =
    (lookup.status === 'faxed' || lookup.status === 'register_only' || lookup.status === 'kb_registered'
      ? lookup.faxedAt
      : undefined) ?? reg.consentFaxedAt
  // register_only → 팩스 승인 뒤 [고객등록 진행] 이 눌린 요청: 동의서 PDF·팩스 발송을 생략하고 고객등록만 실행
  // autoRegister → 팩스 접수(승인 대기) 요청을 스케줄러가 다시 확인해 자동 실행 (같은 registerOnly 흐름 — 팩스 재발송 없음)
  const registerOnly = lookup.status === 'register_only' || autoRegister
  // ⚠ 안전: 자동 경로는 consent_faxed_at 이 기록된 요청만 — 팩스 기록이 없으면 아무것도 하지 않는다(중복 팩스 금지).
  if (autoRegister && !faxedAt) {
    const why = `${insurer.name} 동의서 팩스 접수 기록(consent_faxed_at)이 없어 자동 고객등록을 진행하지 않습니다 — 팩스 재발송 방지.`
    logger.warn(`[${insurer.name}] ${why} (등록ID ${reg.id})`)
    return { kind: 'failed', message: why }
  }
  const consent: PreConsent | null = lookup.status === 'ok' ? lookup.consent : null
  const summary: ProcessSummary = {
    at: new Date().toISOString(),
    dryRun: cfg.dryRun,
    insurerKey: insurer.key,
    insurerName: insurer.name,
    target: insurer.target,
    autoFax: insurer.autoFax,
    registerOnly,
    autoRegister: autoRegister || undefined,
    autoAttempt: opts.autoAttempt,
    faxTarget: displayFax || null,
    registrationId: reg.id,
    stepsDone: [],
    filledFields: [],
    missingValueFields: [],
    notFoundSelectors: [],
    submitted: false,
    submitSkipped: false,
    faxStatus: cfg.dryRun ? 'skipped_dry_run' : registerOnly ? 'skipped_register_only' : 'not_attempted'
  }

  logger.info(
    `[${insurer.name}] ${
      autoRegister
        ? `자동 고객등록(원패스)${opts.autoAttempt ? ` ${opts.autoAttempt}회차` : ''} 처리 시작${opts.autoManual ? ' — 수동 요청 즉시' : ''}`
        : registerOnly
          ? '고객등록만(registerOnly) 처리 시작'
          : '고객등록 처리 시작'
    } — 등록ID ${reg.id} · 고객 ${maskName(reg.customerName)} · 대상 ${insurer.target} · autoFax ${insurer.autoFax ? 'ON' : 'OFF'} · 팩스모드 ${cfg.faxMode}`
  )
  if (autoRegister && cfg.registerConfirmBeforeSubmit) {
    logger.info(
      `[${insurer.name}] 자동 고객등록(원패스 · 무인) — 동의서 PDF·팩스는 다시 보내지 않고 KB 고객등록만 진행합니다. 최종 제출 직전 사람 확인(Enter)은 생략합니다(사람 확인을 유지하려면 KB_AUTO_REGISTER_AFTER_FAX=false).`
    )
  }

  const rrnDigits = String(reg.customer?.rrn ?? '').replace(/\D/g, '')
  if (rrnDigits.length === 13) {
    logger.secret(rrnDigits, '[주민번호]')
    logger.secret(rrnDigits.slice(6), '[주민번호]')
  }

  let stampedPath: string | null = null
  let practiceReport = ''

  try {
    if (!registerOnly && slots.length === 0) {
      throw new Error(`${insurer.name} 양식 슬롯이 없습니다. insurers.config.json 의 slots 또는 slotsPath 를 지정해 주세요.`)
    }
    const consentPrefix = `${insurer.name}고객등록동의서_${sanitizeFilenamePart(reg.customerName)}_`
    // 동의서까지 만들고 팩스에서만 멈췄던 요청 — KB 에 다시 들어가지 않고 저장된 파일로 팩스만 보낸다.
    const saved =
      consent &&
      !registerOnly &&
      !cfg.dryRun &&
      flow.downloadConsentPdf?.beforeRegister === true &&
      flow.registerOnly !== true &&
      cfg.faxMode !== 'none' &&
      insurer.autoFax === true &&
      isSignedToday(consent.signedAt)
        ? await findSavedConsentPdf<NonNullable<ProcessSummary['stamp']>>({
            logDir: cfg.logDir,
            outDir: cfg.outDir,
            insurerKey: insurer.key,
            registrationId: reg.id,
            filePrefix: consentPrefix,
            signedAt: consent.signedAt,
            mark: faxSignatureMark(consent.signedAt)
          })
        : null
    if (saved && consent) {
      stampedPath = saved.path
      summary.pdfPath = saved.path
      summary.stamp = saved.stamp
      summary.consentMark = faxSignatureMark(consent.signedAt)
      summary.reusedPdf = true
      logger.info(
        `[${insurer.name}] 이 서명으로 만든 동의서가 이미 있어 KB 화면을 건너뛰고 팩스만 보냅니다 — ${saved.path} ` +
          `(새로 만들려면 SJ 앱에서 [서명 지우고 다시 받기])`
      )
    }
    // 관리자가 SJ 에 골라 둔 KB 직업 이름 — 못 읽어도 SJ 직업 그대로 찾아본다.
    const kbJobName =
      insurer.key === 'kb손해' && reg.customer?.job ? await sj.readKbJobName?.(reg.customer.job).catch(() => '') : ''
    const runSession = (): Promise<KbSessionResult> => runRegistrationSession({
      insurer,
      flow,
      flowFileName,
      config: cfg,
      registerOnly,
      screenHelper: ctx.screenHelper ?? null,
      formHelper: ctx.formHelper ?? null,
      practice: opts.practice ? (report) => void (practiceReport = report) : undefined,
      // 자동 고객등록(원패스 · 무인)은 최종 제출 직전 Enter 확인 게이트 없이 진행한다(사람 확인을 원하면 KB_AUTO_REGISTER_AFTER_FAX=false).
      confirmSubmit: autoRegister ? async () => true : ctx.confirmSubmit,
      customer: {
        name: reg.customerName || reg.customer?.name || '',
        rrn: reg.customer?.rrn,
        phone: reg.customer?.phone,
        address: reg.customer?.address,
        email: reg.customer?.email,
        birthDate: reg.customer?.birthDate,
        job: reg.customer?.job,
        insurerJob: kbJobName
      },
      logger,
      otpProvider: async (sinceIso: string) => {
        // 이 보험사 OTP만 기다린다 — 다른 보험사 번호를 잘못 집어넣지 않게.
        const r = await sj.waitForFreshOtp({ sinceIso, timeoutMs: cfg.otpTimeoutMs, insurer: insurer.name })
        return r ? r.code : null
      },
      // registerOnly — 동의서 PDF 가 없으니 채움·검증(beforeSubmit)도 거치지 않는다.
      beforeSubmit: registerOnly
        ? undefined
        : async (rawPdfPath: string) => {
            if (!consent) throw new Error('고객 서명이 없어 동의서를 채울 수 없습니다.')
            // 처리하는 동안 자정을 넘기면 동의서 발급일과 서명한 날이 달라진다.
            if (!isSignedToday(consent.signedAt)) {
              throw new Error('처리하는 동안 날짜가 바뀌었습니다. SJ 앱에서 [서명 지우고 다시 받기]로 다시 서명받은 뒤 워커를 다시 켜 주세요.')
            }
            const under14 = isUnder14(reg.customer?.rrn)
            const fillSlots = consentSlotsForCustomer({ key: insurer.key, slots }, under14)
            const signature = under14 ? consent.guardian?.signatureDataUrl : consent.signatureDataUrl
            if (!signature || !fillSlots.some((s) => s.kind === 'signature')) {
              throw new Error(under14 ? '만 14세 미만 고객의 부모 서명을 넣을 수 없어 멈췄습니다. 팩스는 보내지 않았습니다.' : '고객 서명이 없어 동의서를 채울 수 없습니다.')
            }
            if (under14) {
              const diff = await checkChildConsentLayout({ rawPath: rawPdfPath, outDir: cfg.outDir, insurerName: insurer.name, slots })
              if (diff.length) {
                const shown = maskSensitive(diff.join(' / ').split(reg.customerName || '\u0000').join('[고객]'))
                throw Object.assign(new Error(`만 14세 미만 동의서의 칸 배치가 알던 것과 달라 서명을 찍지 않았습니다. 팩스는 보내지 않았습니다 — ${shown.slice(0, 200)}`), {
                  screenReport: `[동의서 배치] ${shown.slice(0, 6000)}`
                })
              }
              logger.info(`[${insurer.name}] 만 14세 미만 동의서 — 법정대리인 칸에 부모 서명을 넣습니다.`)
            }
            // 최종 제출 전에 보험사 슬롯을 채운 동의서 PDF 를 먼저 만들어 검증한다.
            const outName = `${consentPrefix}${timestampForFile()}${cfg.dryRun ? '_DRYRUN' : ''}.pdf`
            stampedPath = join(cfg.outDir, outName)
            const stamp = await stampConsentPdfFile(rawPdfPath, stampedPath, {
              slots: fillSlots,
              // 고객이 서명한 날짜·동의한 항목·본인 서명만 넣는다.
              date: new Date(consent.signedAt),
              agreedItems: consent.agreedItems,
              signerName: consent.signerName,
              signaturePng: new Uint8Array(Buffer.from(signature.split(',')[1], 'base64')),
              extraValues: under14 && consent.guardian ? { guardianName: consent.guardian.name } : null,
              customer: {
                name: reg.customerName || reg.customer?.name,
                rrn: reg.customer?.rrn,
                phone: reg.customer?.phone,
                address: reg.customer?.address,
                email: reg.customer?.email,
                birthDate: reg.customer?.birthDate
              },
              fontPath: cfg.fontPath
            })
            summary.pdfPath = stampedPath
            summary.consentMark = faxSignatureMark(consent.signedAt)
            summary.stamp = {
              outputPath: stampedPath,
              pageCount: stamp.pageCount,
              counts: stamp.counts,
              dateValues: stamp.dateValues,
              signatureIncluded: stamp.signatureIncluded
            }
            logger.info(
              `[${insurer.name}] 동의서 자동 채움 완료 — ${stamp.pageCount}쪽 · V체크 ${stamp.counts.check}곳 · 작성일 ` +
                `${stamp.dateValues.registrationYYYY}/${stamp.dateValues.registrationMM}/${stamp.dateValues.registrationDD} · ` +
                `서명 ${stamp.counts.signature}곳${stamp.signatureIncluded ? '' : '(없음)'} → ${stampedPath}`
            )
            if (stamp.warning) logger.warn(stamp.warning)
            if (!cfg.dryRun && !(await ctx.lease.confirm())) {
              logger.warn(`[${insurer.name}] 다른 PC 가 이어받아 최종 제출을 하지 않습니다.`)
              return false
            }
            return true
          }
    })
    const session: KbSessionResult = saved
      ? {
          consentOnly: true,
          registerOnly: false,
          rawPdfPath: '',
          submitted: false,
          submitSkipped: false,
          filledFields: [],
          missingValueFields: [],
          notFoundSelectors: [],
          otpReceived: false,
          stepsDone: ['savedConsentPdf']
        }
      : await runSession()
    if (opts.practice) await sj.saveScreenReport(practiceReport || '[연습] 끝났지만 확인 결과가 없습니다.').catch(() => undefined)

    summary.stepsDone = session.stepsDone
    summary.filledFields = session.filledFields
    summary.missingValueFields = session.missingValueFields
    summary.notFoundSelectors = session.notFoundSelectors
    summary.submitted = session.submitted
    summary.submitSkipped = session.submitSkipped

    if (cfg.dryRun) {
      logger.info(
        `[DRY_RUN] 종료 — ${registerOnly ? '고객등록만(registerOnly) · ' : session.consentOnly ? '' : `${insurer.name} 최종 제출 건너뜀 · `}` +
          `팩스 발송 건너뜀(autoFax ${insurer.autoFax ? 'ON' : 'OFF'} · 팩스모드 ${cfg.faxMode} · 대상 ${insurer.target}${displayFax ? ` → ${displayFax}` : ''}) · 상태 변경 안 함. ` +
          `생성된 PDF: ${stampedPath ?? '없음'}`
      )
      writeSummary(summary)
      return { kind: 'skipped', reason: 'dry_run' }
    }

    // ── 팩스 승인 후 고객등록만(registerOnly) 끝 — 제출 성공이면 완료 처리, 아니면 메모만 남기고 상태 유지 ──
    if (registerOnly) {
      if (!session.submitted) {
        const why = `${insurer.name} 고객등록 최종 제출이 완료되지 않았습니다 — 상태를 바꾸지 않았습니다.`
        logger.warn(`[${insurer.name}] ${why}`)
        if (!autoRegister) await sj.markRegistrationNote(reg.id, `[${tag}자동화] ${why}`).catch(() => undefined)
        writeSummary(summary)
        return { kind: 'failed', message: why }
      }
      const doneMemo = autoRegister
        ? autoRegisterDoneMemo(insurer.name, tag)
        : `[${tag}자동화] ${insurer.name} 고객등록 완료 — 동의서 팩스 승인 후 고객등록만 진행(registerOnly)`
      const done = await sj
        .markRegistrationDone(reg, doneMemo, insurer.key)
        .catch((): MarkResult => ({ ok: false, error: '완료 처리 실패' }))
      summary.rowDone = done.rowDone
      if (!done.ok) {
        logger.error(`[${insurer.name}] 완료 처리 실패: ${maskSensitive(done.error ?? '알 수 없는 오류')}`)
      } else if (done.rowDone === false) {
        logger.info(
          `[${insurer.name}] 이 요청에는 다른 보험사(${(done.otherInsurers ?? []).join(', ')})가 함께 있어 전체 완료 처리 대신 메모만 남겼습니다.`
        )
      } else {
        logger.info(`[${insurer.name}] SJ-OS 고객등록 완료 처리 완료 (고객 보험사 반영 + 상태 done)`)
      }
      writeSummary(summary)
      return done.ok ? { kind: 'done', rowDone: done.rowDone } : { kind: 'failed', message: done.error ?? '완료 처리 실패' }
    }

    if (!session.consentOnly && !session.submitted) {
      logger.warn(`[${insurer.name}] 최종 제출이 완료되지 않아 팩스 발송·완료 처리를 진행하지 않습니다.`)
      writeSummary(summary)
      return { kind: 'skipped', reason: 'not_submitted' }
    }
    if (!stampedPath) {
      throw new Error('채워진 동의서 PDF 경로가 없습니다.')
    }

    // 팩스 발송을 하지 않고 파일 저장까지만 하는 경우:
    //   · KB_FAX_MODE=none (기본) — 발송 모드 자체가 꺼짐
    //   · 보험사 autoFax !== true — 자동 발송 꺼짐
    if (cfg.faxMode === 'none' || insurer.autoFax !== true) {
      const modeOff = cfg.faxMode === 'none'
      summary.faxStatus = modeOff ? 'skipped_mode_none' : 'skipped_auto_fax_off'
      const why = modeOff ? 'KB_FAX_MODE=none' : 'autoFax=false'
      const savedNote = `동의서 PDF 저장 완료(${why}) — 파일 ${basename(stampedPath)}`
      logger.info(
        `[${insurer.name}] ${modeOff ? '팩스 발송 모드 꺼짐(KB_FAX_MODE=none)' : '자동 팩스 발송 꺼짐(autoFax=false)'} — 발송을 건너뛰고 동의서 PDF 저장까지만 완료: ${stampedPath}`
      )
      if (session.consentOnly) {
        await sj
          .markRegistrationNote(reg.id, `[${tag}자동화] ${insurer.name} 고객등록 ${savedNote}`)
          .catch(() => undefined)
        writeSummary(summary)
        return { kind: 'skipped', reason: modeOff ? 'mode_none' : 'auto_fax_off' }
      }
      const done = await sj
        .markRegistrationDone(
          reg,
          `[${tag}자동화] ${insurer.name} 고객등록 완료 · ${savedNote}`,
          insurer.key
        )
        .catch((): MarkResult => ({ ok: false, error: '완료 처리 실패' }))
      summary.rowDone = done.rowDone
      if (!done.ok) logger.error(`[${insurer.name}] 완료 처리 실패: ${maskSensitive(done.error ?? '알 수 없는 오류')}`)
      writeSummary(summary)
      return done.ok ? { kind: 'done', rowDone: done.rowDone } : { kind: 'failed', message: done.error ?? '완료 처리 실패' }
    }

    // 다른 PC 가 이어받았으면 같은 동의서를 두 번 보내지 않는다.
    if (!(await ctx.lease.confirm())) {
      summary.faxStatus = 'skipped_other_pc'
      logger.warn(`[${insurer.name}] 이 PC 차례가 아니어서 팩스를 보내지 않았습니다 — 동의서 PDF: ${stampedPath}`)
      writeSummary(summary)
      return { kind: 'skipped', reason: 'other_pc' }
    }

    // 팩스 발송 — 솔라피(send-claim-fax 엣지함수) 또는 엔팩스(PC 크롬 웹 발송).
    // 목적지 FAX 는 솔라피는 서버가, 엔팩스는 보험사 공식 접수 FAX 표시값으로 정한다.
    const faxSenderLabel = cfg.faxMode === 'enfax' ? '엔팩스' : '솔라피'

    // 동의서를 만드는 사이에 사람이 앱에서 접수로 표시했거나 다른 PC 가 보냈으면 다시 보내지 않는다.
    const latest = await sj.fetchPreConsent(reg, insurer.key).catch(() => null)
    if (latest && ['faxed', 'register_only', 'kb_registered', 'register_unconfirmed', 'fax_unconfirmed'].includes(latest.status)) {
      summary.faxStatus = 'skipped_already_sent'
      logger.warn(`[${insurer.name}] 이미 보냈거나 보냈을 수 있는 요청이라 팩스를 보내지 않았습니다 — 등록ID ${reg.id}`)
      writeSummary(summary)
      return { kind: 'skipped', reason: 'already_sent' }
    }

    // 중복 발송 방지 — [팩스보내기]를 누르기 직전에 '보내는 중' 기록을 이 PC 와 서버 메모에 남긴다.
    const signatureMark = faxSignatureMark(consent?.signedAt)
    const previousMemo = humanRegistrationMemo(latest?.status === 'ok' ? latest.note : lookup.status === 'ok' ? lookup.note : '')
    const faxNote = (detail: string, unconfirmed: boolean): string =>
      buildRegistrationFaxFailureNote({
        tag: `${tag}자동화`,
        prefix: session.consentOnly ? '' : `${insurer.name} 고객등록은 완료됐지만 `,
        senderLabel: faxSenderLabel,
        fax: displayFax,
        detail,
        unconfirmed,
        signatureMark,
        previousMemo
      })
    const onSending = async (): Promise<boolean> => {
      ctx.faxAttempts?.set(reg.id, signatureMark)
      const saved = await saveMark(() =>
        sj.markRegistrationNote(reg.id, faxNote('팩스를 보내기 시작했습니다. 보내는 중이면 잠시 뒤 이 안내가 바뀝니다. 계속 남아 있으면 발송결과를 확인해 주세요.', true))
      )
      if (!saved.ok) {
        logger.error(`[${insurer.name}] '보내는 중' 기록을 서버에 저장하지 못했습니다: ${maskSensitive(saved.error ?? '알 수 없는 오류')}`)
      }
      return saved.ok
    }
    // 엔팩스 창이 열려 있는 동안 사람이 앱에서 [나갔음] 또는 [안 나갔음 · 다시 보내기]를 눌렀는지.
    const resendTokenBefore = latest?.status === 'ok' ? latest.resendToken : undefined
    let decision: 'faxed' | 'resend' | null = null
    const decidedInApp = async (): Promise<'faxed' | 'resend' | null> => {
      if (decision || !session.consentOnly) return decision
      const current = await sj.fetchPreConsent(reg, insurer.key).catch(() => null)
      if (current && ['faxed', 'register_only', 'kb_registered', 'register_unconfirmed'].includes(current.status)) decision = 'faxed'
      else if (current?.status === 'ok' && current.resendToken && current.resendToken !== resendTokenBefore) decision = 'resend'
      return decision
    }
    const pdfBytes = new Uint8Array(readFileSync(stampedPath))
    const gate = await sendConsentFaxIfEnabled({
      sj,
      insurer,
      fax: displayFax || undefined,
      faxMode: cfg.faxMode,
      dryRun: cfg.dryRun,
      enfax: cfg.enfax,
      pdfPath: stampedPath,
      logDir: cfg.logDir,
      browserChannel: cfg.browserChannel,
      headless: cfg.headless,
      otpRelay: ctx.enfaxOtpRelay ?? null,
      screenHelper: ctx.screenHelper ?? null,
      onSending,
      isSettled: async () => (await decidedInApp()) !== null,
      logger,
      input: {
        pdfBytes,
        fileName: basename(stampedPath),
        customerId: reg.customerId,
        customerName: reg.customerName,
        note: `${insurer.name} 고객등록 동의서`
      }
    })
    if (!gate.attempted) {
      // 여기까지 왔으면 autoFax=true 이므로 방어적 처리만.
      if (gate.skipped === 'no_fax_target') {
        summary.faxStatus = 'skipped_no_fax_target'
        const msg = `${insurer.name} 공식 접수 FAX 번호가 확인되지 않아 엔팩스로 보내지 않았습니다. 동의서 PDF(${basename(stampedPath)})를 직접 팩스로 보내주세요.`
        logger.warn(`[${insurer.name}] ${msg}`)
        await sj.markRegistrationNote(reg.id, `[${tag}자동화] ${msg}`).catch(() => undefined)
      } else if (gate.skipped === 'dry_run') {
        summary.faxStatus = 'skipped_dry_run'
        logger.warn(`[${insurer.name}] DRY_RUN 이라 팩스를 보내지 않았습니다 — 동의서 PDF: ${stampedPath}`)
      } else {
        summary.faxStatus = gate.skipped === 'mode_none' ? 'skipped_mode_none' : 'skipped_auto_fax_off'
        logger.warn(`[${insurer.name}] 팩스 발송을 건너뜀(${gate.skipped ?? '알 수 없음'}) — 동의서 PDF: ${stampedPath}`)
      }
      writeSummary(summary)
      return { kind: 'skipped', reason: gate.skipped ?? 'not_attempted' }
    }
    const fax = gate.result
    if (!fax) {
      summary.faxStatus = 'failed'
      writeSummary(summary)
      return { kind: 'failed', message: '팩스 발송 결과를 받지 못했습니다.' }
    }
    if (!fax.ok) {
      const decided = cfg.faxMode === 'enfax' ? await decidedInApp() : null
      if (decided) {
        // 사람이 이미 결과를 정했다 — '미발송·확인 필요' 메모로 덮어쓰지 않는다.
        ctx.faxAttempts?.clear(reg.id)
        summary.faxStatus = decided === 'faxed' ? 'sent' : 'failed'
        logger.info(
          `[${insurer.name}] SJ 앱에서 ${decided === 'faxed' ? '팩스 접수로 표시했습니다 — 고객등록으로 이어갑니다.' : '다시 보내기를 요청했습니다 — 처음부터 다시 진행합니다.'} 등록ID ${reg.id}`
        )
        writeSummary(summary)
        return decided === 'faxed' ? { kind: 'consent_faxed' } : { kind: 'skipped', reason: 'resend_requested' }
      }
      summary.faxStatus = 'failed'
      const msg = maskSensitive(fax.error ?? '알 수 없는 오류')
      logger.error(`[${insurer.name}] ${faxSenderLabel} 팩스 ${fax.unconfirmed ? '발송 확인 필요' : '발송 실패'}: ${msg}`)
      const noted = await saveMark(() => sj.markRegistrationNote(reg.id, faxNote(msg, fax.unconfirmed === true)))
      // 확실히 안 나갔고 그 사실이 저장됐을 때만 '보내는 중' 기록을 지운다.
      if (!fax.unconfirmed && noted.ok) ctx.faxAttempts?.clear(reg.id)
      writeSummary(summary)
      return { kind: 'failed', message: msg }
    }
    summary.faxStatus = 'sent'
    if (cfg.faxMode === 'enfax') {
      logger.info(`[${insurer.name}] 엔팩스 팩스 발송 완료 — ${insurer.target}${displayFax ? ` → ${displayFax}` : ''}`)
    } else {
      logger.info(
        `[${insurer.name}] 솔라피 팩스 접수 완료 — ${insurer.target}${displayFax ? ` → ${displayFax}` : ''} (접수ID ${fax.submissionId ?? '-'})`
      )
    }

    const marked = await saveMark(() => sj.markConsentFaxed(reg.id, insurer.key))
    if (!marked.ok) {
      ctx.faxAttempts?.set(reg.id, signatureMark)
      logger.error(
        `${maskSensitive(marked.error ?? '팩스 접수 표시 실패')} — 팩스는 이미 접수됐습니다. 다시 보내지 않도록 보류했으니 SJ 앱 고객등록 관리에서 [나갔음 · 접수로 표시]를 눌러 주세요.`
      )
      await saveMark(() =>
        sj.markRegistrationNote(reg.id, faxNote('팩스는 나갔지만 접수 표시를 저장하지 못했습니다. [나갔음 · 접수로 표시]를 눌러 주세요.', true))
      )
    } else {
      ctx.faxAttempts?.clear(reg.id)
      // '보내는 중' 메모를 치운다 — 사람이 써 둔 메모가 있었으면 그대로 돌려놓는다.
      if (cfg.faxMode === 'enfax' && session.consentOnly) {
        await saveMark(() =>
          sj.markRegistrationNote(reg.id, previousMemo || `[${tag}자동화] 동의서 팩스 발송 완료(엔팩스) — ${insurer.name} 승인 대기`)
        )
      }
    }
    if (session.consentOnly) {
      if (marked.ok) {
        logger.info(
          `[${insurer.name}] SJ 앱에 승인 대기로 표시하고 저장된 고객 서명을 지웠습니다. ${insurer.name} 승인 뒤 고객등록을 진행해 주세요.`
        )
      }
      writeSummary(summary)
      return marked.ok ? { kind: 'consent_faxed' } : { kind: 'failed', message: marked.error ?? '팩스 접수 표시 실패' }
    }

    const done = await sj.markRegistrationDone(
      reg,
      `[${tag}자동화] ${insurer.name} 고객등록 완료 · 동의서 팩스${displayFax ? ` ${displayFax}` : ''} 접수`,
      insurer.key
    )
    summary.rowDone = done.rowDone
    if (!done.ok) {
      logger.error(`[${insurer.name}] 완료 처리 실패: ${maskSensitive(done.error ?? '알 수 없는 오류')}`)
    } else if (done.rowDone === false) {
      logger.info(
        `[${insurer.name}] 이 요청에는 다른 보험사(${(done.otherInsurers ?? []).join(', ')})가 함께 있어 전체 완료 처리 대신 메모만 남겼습니다.`
      )
    } else {
      logger.info(`[${insurer.name}] SJ-OS 고객등록 완료 처리 완료 (고객 보험사 반영 + 상태 done)`)
    }
    writeSummary(summary)
    return done.ok ? { kind: 'done', rowDone: done.rowDone } : { kind: 'failed', message: done.error ?? '완료 처리 실패' }
  } catch (e) {
    const msg = maskSensitive(e instanceof Error ? e.message : String(e))
    summary.error = msg
    // KB 동의 승인이 아직 전이라는 신호(승인 대기 문구·요소) — 실패로 닫지 않고 '승인 대기'로 돌려 재시도한다.
    if (registerOnly && isConsentPendingFailure(e)) {
      summary.pendingConsent = true
      logger.info(
        `[${insurer.name}] KB 동의 승인 대기 중 — ${msg}${autoRegister ? ` (자동 시도 ${opts.autoAttempt ?? 0}회차 · 실패 처리 안 함)` : ' · 실패 처리 안 함'}`
      )
      if (!autoRegister && !cfg.dryRun) {
        await sj
          .markRegistrationNote(reg.id, `[${tag}자동화] 동의 승인 대기 중 — ${insurer.name} 승인이 아직 확인되지 않았습니다.`)
          .catch(() => undefined)
      }
      writeSummary(summary)
      return { kind: 'pending_consent', message: msg }
    }
    if (autoRegister && isOtpTimeoutFailure(e)) {
      logger.warn(`[${insurer.name}] ${msg} — 고객등록 화면에 들어가기 전이라 자동으로 다시 시도합니다.`)
      writeSummary(summary)
      return { kind: 'otp_timeout', message: msg }
    }
    if (isPortalNotOpenedFailure(e)) {
      logger.warn(`[${insurer.name}] ${msg}`)
      writeSummary(summary)
      const shape = String((e as { screenReport?: unknown }).screenReport ?? '')
      if (shape && !cfg.dryRun) await sj.saveScreenReport(shape).catch(() => undefined)
      return { kind: 'portal_not_opened', message: msg, what: (e as { what?: string }).what }
    }
    logger.error(`[${insurer.name}] 처리 실패: ${msg}`)
    const screenReason = String((e as { screenReason?: unknown } | null)?.screenReason ?? '')
    // 막힌 화면의 모양을 서버에 남긴다 — 고객 정보는 들어 있지 않다(screenReport.ts).
    const screenReport = String((e as { screenReport?: unknown } | null)?.screenReport ?? '')
    if (opts.practice) await sj.saveScreenReport(`[연습] 멈춤 — ${screenReason || msg}\n${screenReport}`).catch(() => undefined)
    else if (screenReport && !cfg.dryRun) await sj.saveScreenReport(screenReport).catch(() => undefined)
    if (!cfg.dryRun && !autoRegister) {
      await sj
        .markRegistrationNote(
          reg.id,
          registerOnly && isSubmitUnconfirmedFailure(e)
            ? autoRegisterUnconfirmedMemo(tag, lookup.status === 'register_only' ? lookup.requestedAt : undefined, maskSensitive(screenReason))
            : `[${tag}자동화] 처리 실패 — ${briefScreenError(msg)}`
        )
        .catch(() => undefined)
    }
    writeSummary(summary)
    return { kind: 'failed', message: msg, submitUnconfirmed: isSubmitUnconfirmedFailure(e), screenReason }
  }
}

type AutoRegisterRowResult = 'ok' | 'lease_lost'

/**
 * 팩스 접수(승인 대기) 요청 1건 — 원패스 자동 고객등록 스케줄러 처리.
 *   · decide  : 지금 시도할지 · 다음 확인 시각까지 기다릴지 · 자동 재시도를 종료할지
 *   · 시도    : processRegistration(autoRegister=true) — registerOnly 흐름만 탄다(동의서 PDF·팩스 발송 없음 → 팩스 재발송 0)
 *   · 결과    : 완료 → 상태 done · 승인 대기·인증번호 지연 → 백오프로 다음 확인 · 되돌릴 수 없는 오류 → 중단 + 수동 재시도 안내 메모
 * 사용자가 [KB 승인됨 · 고객등록 진행] 을 누른 수동 요청(register_requested_at)은 백오프를 건너뛰고 바로 시도한다.
 */
async function handleAutoRegisterRow(args: {
  ctx: WorkerContext
  runnable: RunnableInsurer
  reg: KbRegistration
  lookup: PreConsentLookup
  tracker: AutoRegisterTracker
  held: Map<string, string>
  writeSummary: (s: ProcessSummary) => void
  now: () => Date
}): Promise<AutoRegisterRowResult> {
  const { ctx, runnable, reg, lookup, tracker, held, writeSummary, now } = args
  const { cfg, logger, sj } = ctx
  const { insurer } = runnable
  const tag = automationTagFor(insurer)
  const manual = lookup.status === 'register_only'
  const consentFaxedAt =
    (lookup.status === 'faxed' || lookup.status === 'register_only' || lookup.status === 'kb_registered'
      ? lookup.faxedAt
      : undefined) ?? reg.consentFaxedAt
  const registerRequestedAt =
    lookup.status === 'register_only' ? lookup.requestedAt ?? reg.registerRequestedAt ?? 'requested' : undefined
  const key = compositeKey(insurer.key, reg.id, 'auto')
  const holdKey = compositeKey(insurer.key, reg.id, 'auto-hold')
  const holdOnce = (message: string): void => {
    const masked = maskSensitive(message)
    if (held.get(holdKey) !== masked) {
      logger.info(`${insurer.name} · ${maskName(reg.customerName)} · 등록ID ${reg.id} — ${masked}`)
    }
    held.set(holdKey, masked)
  }
  const saveNote = async (memo: string): Promise<void> => {
    const r = await saveMark(() => sj.markRegistrationNote(reg.id, memo))
    if (!r.ok) logger.warn(`[${insurer.name}] 메모 저장 실패${r.error ? `: ${maskSensitive(r.error)}` : ''} — ${memo}`)
  }

  const at = now()
  const decision = tracker.decide({ key, manual, registerRequestedAt, consentFaxedAt, now: at })

  if (decision.action === 'exhausted') {
    if (decision.needsMemo) {
      if (!cfg.dryRun) {
        tracker.markExhausted(key, { consentFaxedAt, now: at })
        await saveNote(autoRegisterExhaustedMemo(tag, registerRequestedAt))
      }
      logger.warn(
        `[${insurer.name}] 자동 고객등록 자동 재시도 종료 — 최대 대기(${tracker.maxWaitMin}분)가 지났거나 중단된 요청입니다. [${tag} 승인됨 · 고객등록 진행]으로 수동 재시도할 수 있습니다. (등록ID ${reg.id})`
      )
    }
    holdOnce(autoRegisterExhaustedMemo(tag, registerRequestedAt))
    return 'ok'
  }

  if (decision.action === 'wait') {
    holdOnce(
      `동의 승인 대기 중 — 재시도 ${decision.attemptsDone}회 · 다음 자동 확인 ${formatHHmm(decision.nextAt)} (${manual ? '수동 요청' : '팩스 접수 후 자동'})`
    )
    return 'ok'
  }

  // ── 지금 시도 ──
  if (cfg.dryRun) {
    // DRY_RUN — KB 포털에 접속하지 않고 '예정'만 로그로 남긴다(상태 파일·메모 변경 없음).
    holdOnce(
      `[DRY_RUN] 자동 고객등록 예정 — ${manual ? '수동 요청 즉시' : '팩스 접수 후 자동'} · 시도 ${decision.attempt}회차 · KB 포털에 접속하지 않고 상태·메모도 바꾸지 않습니다`
    )
    return 'ok'
  }

  if (!(await ctx.lease.begin())) return 'lease_lost'
  try {
    const outcome = await processRegistration(ctx, runnable, reg, lookup, writeSummary, {
      autoRegister: true,
      autoAttempt: decision.attempt,
      autoManual: manual
    })
    if (outcome.kind === 'done') {
      tracker.clear(key)
      await ctx.coverage?.requestAfterRegistration(reg, insurer.key)
      logger.info(`[${insurer.name}] 원패스 자동 고객등록 완료 — 등록ID ${reg.id} · 시도 ${decision.attempt}회차`)
      return 'ok'
    }
    if (outcome.kind === 'pending_consent' || outcome.kind === 'otp_timeout' || outcome.kind === 'portal_not_opened') {
      const waitingFor = { pending_consent: 'KB 동의 승인 대기', otp_timeout: '인증번호 재시도', portal_not_opened: 'KB 화면 접속' }[outcome.kind]
      const entry = tracker.record(key, {
        outcome: 'pending',
        manual,
        freshManual: decision.freshManual,
        registerRequestedAt,
        consentFaxedAt,
        now: now()
      })
      if (entry?.exhaustedAt) {
        await saveNote(autoRegisterExhaustedMemo(tag, registerRequestedAt))
        logger.warn(
          `[${insurer.name}] ${waitingFor} 최대 시간(${tracker.maxWaitMin}분) 만료 — 자동 재시도를 멈춥니다. (등록ID ${reg.id})`
        )
      } else if (entry?.nextAttemptAt) {
        const memoInput = { attempts: entry.attempts, nextAt: entry.nextAttemptAt, tag }
        const memo = { pending_consent: autoRegisterPendingMemo, otp_timeout: autoRegisterOtpRetryMemo, portal_not_opened: portalRetryMemo }[
          outcome.kind
        ](memoInput)
        await saveNote(memo)
        logger.info(`[${insurer.name}] ${{ pending_consent: 'KB 동의 승인 아직 전', otp_timeout: '인증번호 지연', portal_not_opened: 'KB 화면이 열리지 않음' }[outcome.kind]} — ${memo} (등록ID ${reg.id})`)
      }
      return 'ok'
    }
    if (outcome.kind === 'skipped') {
      // registerOnly 자동 경로에선 보통 나오지 않는 결과 — 상태를 건드리지 않고 다음 확인에서 다시 본다.
      const entry = tracker.record(key, {
        outcome: 'pending',
        manual,
        freshManual: decision.freshManual,
        registerRequestedAt,
        consentFaxedAt,
        now: now()
      })
      logger.warn(
        `[${insurer.name}] 자동 고객등록 건너뜀(${outcome.reason}) — 상태 유지${entry?.nextAttemptAt ? ` · 다음 확인 ${formatHHmm(entry.nextAttemptAt)}` : ''}`
      )
      return 'ok'
    }
    // failed(또는 예상 밖의 consent_faxed) — 되돌릴 수 없는 오류: 자동 재시도를 멈추고 수동 재시도 안내 메모를 남긴다(상태는 requested 유지).
    const failureDetail = outcome.kind === 'failed' ? outcome.message : '예상치 못한 동의서 단계 결과(팩스 재발송 방지 위해 중단)'
    tracker.record(key, {
      outcome: 'hard',
      manual,
      freshManual: decision.freshManual,
      registerRequestedAt,
      consentFaxedAt,
      now: now()
    })
    const screenReason = maskSensitive(outcome.kind === 'failed' ? (outcome.screenReason ?? '') : '')
    const unconfirmed = outcome.kind === 'failed' && outcome.submitUnconfirmed === true
    if (unconfirmed) {
      // 저장하는 사이 [진행]이 눌렸어도 결과를 보고 누른 것이 아니므로, 그 요청까지 함께 막는다.
      const latest = await sj.fetchPreConsent(reg, insurer.key).catch(() => null)
      await saveNote(autoRegisterUnconfirmedMemo(tag, latest?.status === 'register_only' ? latest.requestedAt : registerRequestedAt, screenReason))
    } else {
      await saveNote(autoRegisterExhaustedMemo(tag, registerRequestedAt, screenReason))
    }
    logger.warn(
      `[${insurer.name}] 자동 고객등록 중단 — ${maskSensitive(failureDetail)} · 자동 재시도를 멈추고 수동 재시도 안내 메모를 남겼습니다. (등록ID ${reg.id})`
    )
    return 'ok'
  } finally {
    await ctx.lease.end()
  }
}

/** 연습 — 저장과 팩스 없이 고객등록을 끝까지 해 보고, 막힌 곳을 화면 보고로 남긴다. 요청 상태와 메모는 바꾸지 않는다. */
async function runPractice(ctx: WorkerContext): Promise<void> {
  const id = await ctx.sj.takePractice?.().catch(() => null)
  if (!id) return
  for (const runnable of ctx.targets) {
    const reg = (await ctx.sj.fetchPendingRegistrationsForInsurer(runnable.insurer.key).catch(() => [])).find((r) => r.id === id)
    if (!reg?.consentFaxedAt) continue
    if (!(await ctx.lease.begin())) return
    try {
      ctx.logger.info(`[연습] ${runnable.insurer.name} 고객등록을 저장 없이 끝까지 해 봅니다 — 등록ID ${id}`)
      const outcome = await processRegistration(
        { ...ctx, cfg: { ...ctx.cfg, dryRun: true } },
        runnable,
        reg,
        { status: 'register_only', faxedAt: reg.consentFaxedAt } as PreConsentLookup,
        () => undefined,
        { autoRegister: true, practice: true }
      )
      ctx.logger.info(`[연습] 끝 — ${outcome.kind}`)
    } finally {
      await ctx.lease.end()
    }
    return
  }
}

async function runOnce(ctx: WorkerContext, seen: Set<string>, held: Map<string, string> = new Map()): Promise<number> {
  const { cfg, logger, sj, targets } = ctx
  let hadError = false
  const nowFn = ctx.now ?? (() => new Date())
  const autoAfterFax = cfg.autoRegisterAfterFax !== false
  const tracker =
    ctx.autoRegister ??
    createAutoRegisterTracker({
      statePath: cfg.autoRegisterStatePath ?? null,
      backoffSec: cfg.autoRegisterBackoffSec,
      maxWaitMin: cfg.autoRegisterMaxWaitMin,
      onWarn: (m) => logger.warn(m)
    })

  const portalRetries = (ctx.portalRetries ??= new Map())
  const faxAttempts = (ctx.faxAttempts ??= createFaxAttemptStore({
    statePath: cfg.faxAttemptStatePath ?? null,
    onWarn: (m) => logger.warn(m)
  }))

  const writeSummaryFor = (s: ProcessSummary): void => {
    const dir = join(cfg.logDir, 'summaries')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const file = join(dir, `summary_${s.insurerKey}_${s.registrationId}_${timestampForFile(new Date(s.at))}.json`)
    writeFileSync(file, JSON.stringify(s, null, 2), 'utf8')
    logger.info(`요약 저장: ${file}`)
  }

  for (const runnable of targets) {
    const { insurer } = runnable
    let regs: KbRegistration[]
    try {
      regs = await sj.fetchPendingRegistrationsForInsurer(insurer.key)
    } catch (e) {
      hadError = true
      logger.error(`[${insurer.name}] 대기 목록 조회 실패: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
      continue
    }
    if (regs.length === 0) {
      logger.info(`${insurer.name} 고객등록 대기 없음`)
      continue
    }
    const registerOnlyRun = isRegisterOnlyRun(runnable.flow, cfg.registerOnly)

    for (const reg of regs) {
      let lookup: PreConsentLookup
      try {
        lookup = await sj.fetchPreConsent(reg, insurer.key)
      } catch (e) {
        lookup = { status: 'invalid', reason: e instanceof Error ? e.message : String(e) }
      }

      if (lookup.status === 'ok') {
        const mark = faxSignatureMark(lookup.consent.signedAt)
        if (lookup.resendToken) {
          // 사람이 엔팩스 발송결과에서 '안 나갔음'을 확인하고 다시 보내기를 눌렀다.
          if (!cfg.dryRun) faxAttempts.clear(reg.id)
        } else if (mark && faxAttempts.get(reg.id) === mark) {
          // 서버 메모가 지워졌어도 이 PC 는 이 서명으로 [팩스보내기]를 누른 적이 있다 — 메모를 되살리고 보류한다.
          if (!cfg.dryRun) {
            await sj
              .markRegistrationNote(
                reg.id,
                buildRegistrationFaxFailureNote({
                  tag: `${automationTagFor(insurer)}자동화`,
                  senderLabel: '엔팩스',
                  detail: '이 서명으로 팩스를 보낸 기록이 PC에 남아 있습니다.',
                  unconfirmed: true,
                  signatureMark: mark,
                  previousMemo: humanRegistrationMemo(lookup.note)
                })
              )
              .catch(() => undefined)
          }
          lookup = { status: 'fax_unconfirmed' }
        }
      }

      // 팩스 접수(승인 대기 · consent_faxed_at) 요청은 자동 고객등록 스케줄러가 맡는다.
      //   · register_only(수동 [KB 승인됨 · 고객등록 진행]) → 백오프를 건너뛰고 바로 시도
      //   · faxed → 팩스 10분 뒤 첫 시도, 승인 대기면 백오프로 registerOnly 흐름 재시도(동의서 PDF·팩스 발송 없음)
      //   · KB_AUTO_REGISTER_AFTER_FAX=false 를 명시하면 이 경로를 끄고 예전처럼 '승인 대기'로 보류한다.
      if (autoAfterFax && (lookup.status === 'faxed' || lookup.status === 'register_only')) {
        const r = await handleAutoRegisterRow({
          ctx,
          runnable,
          reg,
          lookup,
          tracker,
          held,
          writeSummary: writeSummaryFor,
          now: nowFn
        })
        if (r === 'lease_lost') return hadError ? 1 : 0
        continue
      }

      // 팩스 승인 뒤 [고객등록 진행] 이 눌린 요청(register_requested_at)은 앞서 동의서 단계를 처리했어도 다시 집는다.
      // 서명을 새로 받으면(signedAt 이 바뀌면) 워커를 껐다 켜지 않아도 새 서명으로 다시 처리한다. 같은 서명은 한 번만 처리한다.
      const ck =
        compositeKey(insurer.key, reg.id, reg.registerRequestedAt ? 'register' : 'consent') +
        (lookup.status === 'ok' ? `:${lookup.consent.signedAt}${lookup.resendToken ? `:${lookup.resendToken}` : ''}` : '')
      if (seen.has(ck)) continue
      const portalRetry = portalRetries.get(ck)
      if (portalRetry && nowFn().getTime() < portalRetry.nextAtMs) continue
      // consent_faxed_at 이 있어도 register_requested_at 이 있으면 'register_only' 로 진행한다.
      // (없으면 'faxed' 로 보류 · registerOnly 실행 중에는 서명만 받은 요청('ok')도 보류)
      const reason = consentHoldReason(lookup, insurer.name, { registerOnly: registerOnlyRun })
      if (reason) {
        // 아직 진행할 수 없으면 보험사 포털에 접속하지 않는다. 같은 이유는 한 번만 알린다.
        const masked = maskSensitive(reason)
        if (held.get(ck) !== masked) {
          logger.info(`${insurer.name} · ${maskName(reg.customerName)} · 등록ID ${reg.id} — ${masked}`)
        }
        held.set(ck, masked)
        continue
      }
      if (lookup.status === 'ok' && isOnHold(lookup.note)) {
        if (held.get(ck) !== '보류') logger.info(`${insurer.name} · ${maskName(reg.customerName)} · 등록ID ${reg.id} — 메모가 [보류]라 진행하지 않습니다.`)
        held.set(ck, '보류')
        continue
      }
      if (!(await ctx.lease.begin())) return hadError ? 1 : 0
      seen.add(ck)
      try {
        const outcome = await processRegistration(ctx, runnable, reg, lookup, writeSummaryFor)
        if (outcome.kind === 'done') await ctx.coverage?.requestAfterRegistration(reg, insurer.key)
        if (outcome.kind === 'portal_not_opened') {
          // 아무것도 누르기 전이므로 워커를 껐다 켜지 않아도 잠시 뒤 처음부터 다시 한다.
          const attempts = (portalRetry?.attempts ?? 0) + 1
          const delaySec = PORTAL_RETRY_DELAYS_SEC[attempts - 1]
          const tag = automationTagFor(insurer)
          let memo = `[${tag}자동화] 처리 실패 — ${outcome.message} 화면이 정상으로 돌아온 뒤 PC 워커를 다시 켜면 처음부터 다시 시도합니다.`
          if (delaySec !== undefined) {
            const nextAt = new Date(nowFn().getTime() + delaySec * 1000)
            memo = portalRetryMemo({ attempts, nextAt, tag, what: outcome.what })
            portalRetries.set(ck, { attempts, nextAtMs: nextAt.getTime() })
            seen.delete(ck)
          }
          logger.warn(`${memo} (등록ID ${reg.id})`)
          // 다시 보내기 요청 메모는 지우면 요청이 사라지므로, 다시 할 예정이면 그대로 둔다.
          if (!cfg.dryRun && !(delaySec !== undefined && lookup.status === 'ok' && lookup.resendToken)) {
            const previous = humanRegistrationMemo(lookup.status === 'ok' ? lookup.note : '')
            await sj.markRegistrationNote(reg.id, withPreviousMemo(memo, previous)).catch(() => undefined)
          }
        } else {
          portalRetries.delete(ck)
        }
        if (outcome.kind === 'consent_faxed' && autoAfterFax) {
          const firstDelaySec = cfg.autoRegisterBackoffSec?.[0] ?? AUTO_REGISTER_DEFAULT_BACKOFF_SEC[0]
          const firstAt = new Date(nowFn().getTime() + firstDelaySec * 1000)
          const firstLabel = firstDelaySec > 0 ? `${firstDelaySec % 60 === 0 ? `${firstDelaySec / 60}분` : `${firstDelaySec}초`} 뒤부터` : '팩스 접수 직후 즉시'
          logger.info(
            `[${insurer.name}] 동의서 팩스 접수 · 승인 대기 — ${firstLabel} 자동으로 고객등록을 확인합니다(첫 확인 ${formatHHmm(firstAt)} · 최대 ${cfg.autoRegisterMaxWaitMin ?? AUTO_REGISTER_DEFAULT_MAX_WAIT_MIN}분 · 팩스는 다시 보내지 않음). 등록ID ${reg.id}`
          )
        }
      } finally {
        await ctx.lease.end()
      }
    }
  }

  // KB 보장분석 자동 받기 — 고객등록을 모두 본 뒤 한 주기에 1건만 한다(고객등록이 먼저).
  if (ctx.coverage && !cfg.registerOnly) {
    if ((await ctx.coverage.runOnce()) === 'lease_lost') return hadError ? 1 : 0
  }

  // 보험금 청구 엔팩스 대기열 (enfax_fax_queue · kind='claim') — KB_FAX_MODE=enfax 일 때만.
  // 두 PC 가 동시에 돌아도 DB 함수가 pending 1건을 원자적으로 선점하므로 같은 건을 두 번 보내지 않는다.
  if (cfg.faxMode === 'enfax') {
    try {
      const q = await runEnfaxClaimQueueOnce({ cfg, gateway: ctx.queue, logger, otpRelay: ctx.enfaxOtpRelay ?? null, screenHelper: ctx.screenHelper ?? null })
      if (q.error) hadError = true
      if (q.claimed > 0) {
        logger.info(
          `[청구 팩스 대기열] ${q.claimed}건 처리 — 발송 완료 ${q.sent} · 실패 ${q.failed}`
        )
      }
    } catch (e) {
      hadError = true
      logger.error(`[청구 팩스 대기열] 처리 실패: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
    }
  }

  // PC 워커 문자 릴레이 (sms_outbox_queue) — .env 에 솔라피 키 3개가 모두 있을 때만.
  // 상주 모드에서는 이 함수와 별개로 3초 타이머가 가볍게 대기열을 확인한다.
  if (ctx.smsRelay) {
    try {
      const r = await runSmsOutboxOnce({ cfg: ctx.smsRelay.cfg, gateway: ctx.smsRelay.gateway, logger })
      if (r.error) hadError = true
      if (r.claimed > 0) {
        logger.info(
          `[문자 릴레이] ${r.claimed}건 처리 — 발송 완료 ${r.sent} · 실패 ${r.failed}${r.retried ? ` · 재시도 ${r.retried}` : ''}`
        )
      }
    } catch (e) {
      hadError = true
      logger.error(`[문자 릴레이] 처리 실패: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
    }
  }
  return hadError ? 1 : 0
}

async function buildContext(): Promise<{ ctx: WorkerContext | null; args: CliArgs; codes: number | null }> {
  const args = parseCliArgs(process.argv.slice(2))
  const baseDir = resolve(__dirname, '..')
  loadDotEnvFile(join(baseDir, '.env'))
  let cfg: WorkerConfig
  try {
    cfg = loadConfig(process.env, { baseDir, forceDryRun: args.dryRunFlag, registerOnly: args.registerOnlyFlag })
  } catch (e) {
    const msg = e instanceof InsurersConfigInvalidError || e instanceof Error ? e.message : String(e)
    // 로거 형식·마스킹으로 남긴다 — start-kb-worker.bat 은 이 형식의 ERROR 줄만 창에 보여 준다.
    createLogger({ prefix: 'KB', sink: (line) => console.error(line) }).error(`설정 오류: ${msg}`)
    return { ctx: null, args, codes: 2 }
  }

  for (const dir of [cfg.logDir, cfg.outDir, cfg.downloadDir]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  }
  const logFile = join(cfg.logDir, `worker-${timestampForFile().slice(0, 8)}.log`)
  const logger = createLogger({
    prefix: 'KB',
    verbose: args.verbose,
    sink: (line) => {
      // Logger 가 이미 마스킹한 줄만 여기로 온다.
      console.log(line)
      try {
        appendFileSync(logFile, line + '\n', 'utf8')
      } catch {
        /* 로그 파일 쓰기 실패는 무시 */
      }
    }
  })

  logger.info('보험사 고객등록 자동화 워커 시작 — ' + describeConfig(cfg))
  if (cfg.dryRun) logger.info('안전 스위치 DRY_RUN=true — 실제 제출·팩스·상태변경은 절대 하지 않습니다.')
  if (cfg.autoRegisterAfterFax !== false) {
    const firstSec = cfg.autoRegisterBackoffSec[0] ?? AUTO_REGISTER_DEFAULT_BACKOFF_SEC[0]
    const firstLabel = firstSec === 0 ? '팩스 접수 직후 즉시' : `첫 확인 ${firstSec}초`
    logger.info(
      `팩스 후 자동 고객등록(원패스) ON — 동의서 팩스 접수(승인 대기) 요청을 ${firstLabel} · 최대 ${cfg.autoRegisterMaxWaitMin}분까지 백오프로 다시 확인해 승인되면 고객등록(registerOnly)까지 자동으로 진행합니다(팩스 재발송 없음). 상태 파일: ${cfg.autoRegisterStatePath}`
    )
  } else {
    logger.info('팩스 후 자동 고객등록(원패스) OFF — 예전처럼 [KB 승인됨 · 고객등록 진행]을 누른 요청만 고객등록합니다.')
  }
  if (args.registerOnlyFlag || cfg.registerOnly) {
    logger.info(
      '고객등록만(registerOnly) 실행 — 동의서 PDF·팩스 발송을 생략합니다. [KB 승인됨 · 고객등록 진행]이 눌린 요청' +
        (cfg.autoRegisterAfterFax !== false ? '과 팩스 접수(승인 대기) 요청을 자동 스케줄로 처리합니다.' : '만 처리합니다.')
    )
  }

  const enabled = enabledInsurers(cfg.insurers)
  if (enabled.length === 0) {
    logger.error('활성 보험사가 없습니다. insurers.config.json 의 insurers[] 에 enabled: true 항목을 1개 이상 두세요.')
    return { ctx: null, args, codes: 2 }
  }

  const targets: RunnableInsurer[] = []
  for (const insurer of enabled) {
    logger.info(`보험사 설정 — ${describeInsurer(insurer)}`)
    const flowFileName = basename(insurer.flowPath) || 'kb-flow.json'
    let flow: RegistrationFlow
    try {
      flow = loadRegistrationFlow(insurer.flowPath)
    } catch (e) {
      if (e instanceof KbFlowMissingError || e instanceof KbFlowInvalidError) {
        logger.error(`[${insurer.name}] ${e.message}`)
        continue
      }
      throw e
    }
    if (flow.insurerKey && normalizeInsurerName(flow.insurerKey) !== insurer.key) {
      logger.warn(
        `[${insurer.name}] ${flowFileName} 의 insurerKey(${flow.insurerKey})가 insurers.config.json 의 key(${insurer.key})와 다릅니다 — 설정의 key 기준으로 진행합니다.`
      )
    }
    if (isLiveRunBlocked(flow, cfg.dryRun)) {
      logger.error(`[${insurer.name}] ${dryRunOnlyMessage(flowFileName)}`)
      continue
    }
    if (!isRegisterOnlyRun(flow, cfg.registerOnly) && (!insurer.slots || insurer.slots.length === 0)) {
      logger.error(
        `[${insurer.name}] 양식 슬롯이 없습니다 — insurers.config.json 에 slots(배열) 또는 slotsPath(JSON 파일)를 지정해 주세요.`
      )
      continue
    }
    targets.push({ insurer, flow, flowFileName })
  }
  if (targets.length === 0) {
    logger.error('실행할 수 있는 활성 보험사가 없습니다 — 위 오류를 확인해 주세요.')
    return { ctx: null, args, codes: 2 }
  }

  if (!(cfg.staffPhone || cfg.staffEmail) || !cfg.staffPassword) {
    logger.error('SJ_STAFF_PHONE / SJ_STAFF_PASSWORD 가 .env 에 없습니다. SJ-OS 계정으로 로그인해야 대기 목록을 읽을 수 있습니다.')
    return { ctx: null, args, codes: 2 }
  }

  let connected: { sj: SjClient; userId: string | null; coverage: CoverageAnalysisStore | null }
  try {
    connected = await connectSjClient({
      supabaseUrl: cfg.supabaseUrl,
      supabaseAnonKey: cfg.supabaseAnonKey,
      staffPhone: cfg.staffPhone,
      staffEmail: cfg.staffEmail,
      staffPassword: cfg.staffPassword,
      dryRun: cfg.dryRun,
      logger,
      otpPollMs: cfg.otpPollMs
    })
  } catch (e) {
    logger.error(`SJ-OS 연결 실패: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
    return { ctx: null, args, codes: 3 }
  }
  if (!connected.userId) {
    logger.error(
      'SJ-OS 로그인은 됐지만 직원 ID(staff_id)를 확인하지 못했습니다 — 본인 요청만 처리할 수 없어 멈춥니다.'
    )
    return { ctx: null, args, codes: 3 }
  }
  logger.info(`SJ-OS 연결 완료 (직원 ID ${connected.userId.slice(0, 8)}…)`)
  logger.info('회원별 격리 — 이 계정으로 올라온 고객등록 요청과 이 계정 폰으로 받은 OTP 만 처리합니다.')
  logger.info(`처리 대상 보험사 ${targets.length}곳: ${targets.map((t) => t.insurer.name).join(', ')}`)

  // KB 보장분석 자동 받기 — 화면 순서 파일이 없거나 잘못돼도 고객등록은 그대로 돈다.
  const kbTarget = targets.find((t) => t.insurer.key === 'kb손해')
  const analysisFileName = analysisFlowFileName(cfg.analysisFlowPath)
  const analysis = loadAnalysisFlow(cfg.analysisFlowPath)
  let analysisFlow: AnalysisFlow | null = null
  if (analysis.status === 'missing') {
    logger.info(`[보장분석] 꺼짐 — ${analysisFileName} 이 없습니다. record-screen.bat 으로 KB 보장분석 화면을 한 번 기록하면 켤 수 있습니다.`)
  } else if (analysis.status === 'invalid') {
    logger.warn(`[보장분석] 꺼짐 — ${analysisFileName} 형식이 올바르지 않습니다: ${analysis.errors.join(' / ')} (고객등록은 그대로 진행합니다)`)
  } else if (!kbTarget || !connected.coverage) {
    logger.info('[보장분석] 꺼짐 — KB손해보험이 처리 대상이 아닙니다.')
  } else {
    analysisFlow = analysis.flow
    logger.info('[보장분석] 켜짐 — KB 고객등록이 끝나거나 보장분석표에서 단추를 누르면 KB 보장분석을 받아 보장분석표에 넣습니다.')
  }

  const lease = createWorkerLease({
    store: connected.sj,
    name: cfg.workerName,
    staffId: connected.userId,
    dryRun: cfg.dryRun,
    features: analysisFlow && !cfg.dryRun ? [COVERAGE_ANALYSIS_FEATURE] : [],
    logger
  })
  const coverage =
    analysisFlow && kbTarget && connected.coverage
      ? createCoverageAnalysis({
          cfg,
          logger,
          lease,
          store: connected.coverage,
          insurer: kbTarget.insurer,
          registrationFlow: kbTarget.flow,
          flow: analysisFlow,
          flowFileName: analysisFileName,
          waitForOtp: async (sinceIso) =>
            (await connected.sj.waitForFreshOtp({ sinceIso, timeoutMs: cfg.otpTimeoutMs, insurer: kbTarget.insurer.name }))?.code ?? null,
          saveScreenReport: (report) => connected.sj.saveScreenReport(report),
          fileNameFor: (name) => `KB보장분석_${sanitizeFilenamePart(name)}_${timestampForFile()}.pdf`
        })
      : null
  const queue = enfaxQueueGatewayFrom(connected.sj)
  // 엔팩스 OTP 릴레이 — 보안로그인 인증번호를 폰 문자(MacroDroid → 엣지)에서 받아 열린 창에 넣는다.
  //   기본 ON. 함수(SQL)가 없으면 화면에서 한 번만 경고하고 사람이 직접 입력하는 예전 동작으로 돌아간다.
  let enfaxOtpRelay: EnfaxOtpRelay | null = null
  if (cfg.faxMode !== 'enfax') {
    logger.info('[엔팩스 OTP 릴레이] 대기 — KB_FAX_MODE=enfax 일 때만 쓸 수 있습니다.')
  } else if (!cfg.enfaxOtpRelay.enabled) {
    logger.info('[엔팩스 OTP 릴레이] OFF (ENFAX_OTP_RELAY=false) — 보안로그인 인증번호는 열린 창에서 직접 입력합니다.')
  } else {
    enfaxOtpRelay = createEnfaxSmsRelay({
      pollMs: cfg.enfaxOtpRelay.pollMs,
      latestSms: () => connected.sj.latestEnfaxOtpSms(),
      claimInbox: () => connected.sj.claimLatestEnfaxOtp()
    })
    logger.info(
      `[엔팩스 OTP 릴레이] ON — 보안로그인 화면에서 ${Math.round(cfg.enfaxOtpRelay.pollMs / 1000) || 2}초마다 엔팩스 인증번호 문자를 확인해 자동 입력합니다([인증번호 받기]도 자동 · 3분 만료 · 1회만 꺼냄 · 값은 로그에 남기지 않음).`
    )
  }
  // AI 화면 도우미 — 보험사 전산이나 엔팩스가 정해진 순서로 풀리지 않을 때만 서버의 AI 에게 묻는다.
  const screenHelper: ScreenHelper | null =
    cfg.aiHelper && !cfg.dryRun ? { decide: (request) => connected.sj.askScreenAgent(request) } : null
  const formHelper: FormHelper | null = screenHelper ? { decideForm: (request) => connected.sj.askFormAgent(request) } : null
  logger.info(
    screenHelper
      ? '[AI 화면 도우미] ON — KB 전산이나 엔팩스가 막히면 AI 가 화면을 보고 판단합니다(개인정보는 가림 · [저장]·[팩스발송]은 누르지 않음).'
      : '[AI 화면 도우미] OFF'
  )
  // PC 워커 문자 릴레이 — .env 의 솔라피 키 3개가 모두 있을 때만 ON. 없으면 안내 한 줄만 남기고 건너뛴다.
  const smsRelayCfg = smsOutboxRelayConfigFromEnv(process.env, cfg.workerName)
  let smsRelay: WorkerContext['smsRelay'] = null
  if (smsRelayCfg) {
    logger.secret(smsRelayCfg.apiKey, '[솔라피 API 키]')
    logger.secret(smsRelayCfg.apiSecret, '[솔라피 API 시크릿]')
    smsRelay = { cfg: smsRelayCfg, gateway: smsOutboxGatewayFrom(connected.sj) }
    logger.info(
      `[문자 릴레이] ON — ${Math.round(SMS_OUTBOX_POLL_INTERVAL_MS / 1000)}초마다 sms_outbox_queue 를 확인해 이 계정으로 올라온 문자(대표 계정이면 전 직원 문자)를 솔라피로 보냅니다 (발신번호 설정됨 · 키 설정됨).`
    )
  } else {
    logger.info(
      '[문자 릴레이] OFF — workers/kb-automation/.env 에 SOLAPI_API_KEY · SOLAPI_API_SECRET · SOLAPI_SENDER_PHONE 이 모두 있어야 동작합니다. 없어도 다른 기능은 그대로 돕니다.'
    )
  }
  // 팩스 접수 뒤 자동 고객등록 재시도 상태 — 로컬 JSON 파일(gitignore)에 저장해 껐다 켜도 이어서 센다.
  const autoRegister = createAutoRegisterTracker({
    statePath: cfg.autoRegisterStatePath ?? null,
    backoffSec: cfg.autoRegisterBackoffSec,
    maxWaitMin: cfg.autoRegisterMaxWaitMin,
    onWarn: (m) => logger.warn(m)
  })
  return {
    ctx: {
      cfg,
      logger,
      sj: connected.sj,
      lease,
      queue,
      enfaxOtpRelay,
      screenHelper,
      formHelper,
      smsRelay,
      targets,
      autoRegister,
      coverage
    },
    args,
    codes: null
  }
}

async function main(): Promise<void> {
  const built = await buildContext()
  if (!built.ctx) {
    process.exitCode = built.codes ?? 1
    return
  }
  const { ctx, args } = built
  const seen = new Set<string>()
  const held = new Map<string, string>()

  const { lease, logger } = ctx

  const updater = createSelfUpdater({ distDir: __dirname, say: (level, message) => logger[level](message), report: (message) => void ctx.sj.saveUpdateStatus?.(message).catch(() => undefined) })
  let updated = false
  let stopping = false
  let wake = (): void => undefined
  const pause = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms)
      wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })

  // Ctrl+C · cmd 창 닫기 — 표시를 지워 다른 PC 가 바로 이어받게 한다.
  const onStop = (signal: string): void => {
    if (stopping) return
    stopping = true
    wake()
    if (isBrowserSessionOpen()) {
      // 보험사 화면을 쓰는 중이면 기다리지 않고 끝낸다(동의서 저장을 몇 분씩 기다릴 수 있다).
      logger.info(`종료 신호(${signal}) — 크롬을 닫고 끝냅니다.`)
      const limit = (work: Promise<void>): Promise<void> => Promise.race([work, sleep(3000)])
      void limit(lease.release())
        .then(() => limit(closeBrowserSession()))
        .finally(() => process.exit(130))
      return
    }
    logger.info(`종료 신호(${signal}) — 하던 일을 마치고 끝냅니다.`)
    void lease.stop()
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => onStop(signal))

  // PC 워커 문자 릴레이 — 상주 모드에서 3초마다 가볍게 대기열을 확인한다.
  // (고객등록 자동화가 브라우저를 몇 분씩 잡고 있어도 문자는 바로 나가도록 별도 타이머로 돈다.)
  let relayTimer: ReturnType<typeof setInterval> | null = null
  let relayBusy = false
  if (args.mode === 'watch' && ctx.smsRelay) {
    const relay = ctx.smsRelay
    relayTimer = setInterval(() => {
      if (stopping || relayBusy) return
      relayBusy = true
      void runSmsOutboxOnce({ cfg: relay.cfg, gateway: relay.gateway, logger })
        .then((r) => {
          if (r.claimed > 0) {
            logger.info(
              `[문자 릴레이] ${r.claimed}건 처리 — 발송 완료 ${r.sent} · 실패 ${r.failed}${r.retried ? ` · 재시도 ${r.retried}` : ''}`
            )
          }
        })
        .catch((e) => {
          logger.error(`[문자 릴레이] 처리 실패: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
        })
        .finally(() => {
          relayBusy = false
        })
    }, SMS_OUTBOX_POLL_INTERVAL_MS)
  }

  try {
    if (args.mode === 'once') {
      while (!stopping && !(await lease.myTurn())) {
        if (lease.isResting()) return
        if (!ctx.cfg.dryRun && !lease.isWaitingForOther()) {
          process.exitCode = 1
          return
        }
        await pause(ctx.cfg.pollIntervalMs)
      }
      if (!stopping) process.exitCode = await runOnce(ctx, seen)
      return
    }

    void updater.version().then((v) => ctx.sj.saveUpdateStatus?.(`켜짐 · 코드 ${v || '모름'}`)).catch(() => undefined)
    logger.info(`상주 모드(--watch) — ${Math.round(ctx.cfg.pollIntervalMs / 1000)}초마다 확인합니다. 멈추려면 Ctrl+C.`)
    while (!stopping) {
      if (await lease.myTurn()) {
        if (!ctx.cfg.dryRun) await runPractice(ctx)
        await runOnce(ctx, seen, held)
      }
      if (stopping) break
      // 한 바퀴가 끝나 아무 일도 하지 않을 때만 새 코드를 받는다.
      // 다른 PC 에 넘기고 쉬는 중이면 받지 않는다 — 다시 켜지면서 일하던 PC 의 차례를 빼앗는다.
      if (!lease.isResting() && !relayBusy && !isBrowserSessionOpen() && (await updater.check())) {
        updated = true
        break
      }
      await pause(ctx.cfg.pollIntervalMs)
    }
  } finally {
    if (relayTimer) clearInterval(relayTimer)
    await lease.release()
  }
  if (updated) process.exit(SELF_UPDATE_EXIT_CODE)
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  main().catch((e) => {
    console.error(`[KB] 치명 오류: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
    process.exitCode = 1
  })
}

export { parseCliArgs, processRegistration, runOnce, handleAutoRegisterRow }

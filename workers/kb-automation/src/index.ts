import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { normalizeInsurerName } from '../../../src/shared/insurance/insurerName'
import { registrationInsurerTag } from '../../../src/shared/insurance/registrationInsurerRegistry'
import { registrationConsentFaxForInsurer } from '../../../src/shared/insurance/registrationConsentFax'
import { buildRegistrationFaxFailureNote } from '../../../src/shared/insurance/registrationFaxNote'
import { isSignedToday, type PreConsent } from '../../../src/renderer/src/services/insurance-claim/registrationPreConsent'
import { describeConfig, loadConfig, loadDotEnvFile, type WorkerConfig } from './config'
import { describeInsurer, enabledInsurers, InsurersConfigInvalidError, type InsurerRuntimeConfig } from './insurerConfig'
import { createLogger, maskName, maskSensitive, type Logger } from './logger'
import {
  connectSjClient,
  consentHoldReason,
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
import { closeBrowserSession, isBrowserSessionOpen, runRegistrationSession } from './kbRunner'
import { stampConsentPdfFile, type StampConsentResult } from './pdfStamp'
import { sendConsentFaxIfEnabled } from './faxGate'
import {
  runEnfaxClaimQueueOnce,
  type EnfaxQueueFinishStatus,
  type EnfaxQueueGateway,
  type EnfaxQueueItem,
  type EnfaxQueueKind
} from './enfaxQueueWorker'
import { createWorkerLease, type WorkerLease } from './workerLease'

/**
 * 멀티 보험사 고객등록 자동화 워커 — 메인 루프.
 *
 *   SJ-OS customer_registrations(status='requested') 중 보험사별 대기 + SJ 앱에서 고객 서명을 받은 건 감지
 *   → otp_codes 에서 실시간 OTP 읽기
 *   → 보험사 포털 로그인(저장 세션/ID·비번) · OTP 입력
 *   → 동의서 PDF 출력 → 그 고객의 동의 항목·서명·서명한 날짜 자동 채움(보험사별 슬롯)
 *   → out/{보험사명}고객등록동의서_{이름}_{ts}.pdf 저장
 *   → (KB_FAX_MODE=solapi·enfax 이고 autoFax: true && DRY_RUN=false 일 때만) 솔라피 또는 엔팩스(PC 크롬)로 팩스 발송 → '승인 대기' 표시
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
  /** 이번 실행에서 돌릴 활성 보험사 + 로드한 flow */
  targets: RunnableInsurer[]
  /** 최종 제출 직전 사람 확인 — 기본은 cmd 창에서 Enter 대기. 테스트에서 바꿔 끼운다. */
  confirmSubmit?: () => Promise<boolean>
}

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

interface ProcessSummary {
  at: string
  dryRun: boolean
  insurerKey: string
  insurerName: string
  target: string
  autoFax: boolean
  /** 팩스 승인 후 고객등록만(registerOnly) 실행이었는지 */
  registerOnly?: boolean
  /** 표시용 FAX (KB 공개 동의서 인쇄값이 아니면 null) */
  faxTarget: string | null
  registrationId: string
  stepsDone: string[]
  filledFields: string[]
  missingValueFields: string[]
  notFoundSelectors: string[]
  pdfPath?: string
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

function compositeKey(insurerKey: string, registrationId: string, phase: 'consent' | 'register' = 'consent'): string {
  return `${insurerKey}:${registrationId}:${phase}`
}

async function processRegistration(
  ctx: WorkerContext,
  runnable: RunnableInsurer,
  reg: KbRegistration,
  lookup: PreConsentLookup,
  writeSummary: (s: ProcessSummary) => void
): Promise<void> {
  const { cfg, logger, sj } = ctx
  const { insurer, flow, flowFileName } = runnable
  const tag = automationTagFor(insurer)
  const displayFax = displayFaxFor(insurer)
  const slots = insurer.slots ?? []
  // register_only → 팩스 승인 뒤 [고객등록 진행] 이 눌린 요청: 동의서 PDF·팩스 발송을 생략하고 고객등록만 실행
  const registerOnly = lookup.status === 'register_only'
  const consent: PreConsent | null = lookup.status === 'ok' ? lookup.consent : null
  const summary: ProcessSummary = {
    at: new Date().toISOString(),
    dryRun: cfg.dryRun,
    insurerKey: insurer.key,
    insurerName: insurer.name,
    target: insurer.target,
    autoFax: insurer.autoFax,
    registerOnly,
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
    `[${insurer.name}] ${registerOnly ? '고객등록만(registerOnly) 처리 시작' : '고객등록 처리 시작'} — 등록ID ${reg.id} · 고객 ${maskName(reg.customerName)} · 대상 ${insurer.target} · autoFax ${insurer.autoFax ? 'ON' : 'OFF'} · 팩스모드 ${cfg.faxMode}`
  )

  const rrnDigits = String(reg.customer?.rrn ?? '').replace(/\D/g, '')
  if (rrnDigits.length === 13) {
    logger.secret(rrnDigits, '[주민번호]')
    logger.secret(rrnDigits.slice(6), '[주민번호]')
  }

  let stampedPath: string | null = null

  try {
    if (!registerOnly && slots.length === 0) {
      throw new Error(`${insurer.name} 양식 슬롯이 없습니다. insurers.config.json 의 slots 또는 slotsPath 를 지정해 주세요.`)
    }
    const session = await runRegistrationSession({
      insurer,
      flow,
      flowFileName,
      config: cfg,
      registerOnly,
      confirmSubmit: ctx.confirmSubmit,
      customer: {
        name: reg.customerName || reg.customer?.name || '',
        rrn: reg.customer?.rrn,
        phone: reg.customer?.phone,
        address: reg.customer?.address,
        email: reg.customer?.email,
        birthDate: reg.customer?.birthDate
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
            // 최종 제출 전에 보험사 슬롯을 채운 동의서 PDF 를 먼저 만들어 검증한다.
            const outName = `${insurer.name}고객등록동의서_${sanitizeFilenamePart(reg.customerName)}_${timestampForFile()}${cfg.dryRun ? '_DRYRUN' : ''}.pdf`
            stampedPath = join(cfg.outDir, outName)
            const stamp = await stampConsentPdfFile(rawPdfPath, stampedPath, {
              slots,
              // 고객이 서명한 날짜·동의한 항목·본인 서명만 넣는다.
              date: new Date(consent.signedAt),
              agreedItems: consent.agreedItems,
              signerName: consent.signerName,
              signaturePng: new Uint8Array(Buffer.from(consent.signatureDataUrl.split(',')[1], 'base64')),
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
      return
    }

    // ── 팩스 승인 후 고객등록만(registerOnly) 끝 — 제출 성공이면 완료 처리, 아니면 메모만 남기고 상태 유지 ──
    if (registerOnly) {
      if (!session.submitted) {
        const why = `${insurer.name} 고객등록 최종 제출이 완료되지 않았습니다 — 상태를 바꾸지 않았습니다.`
        logger.warn(`[${insurer.name}] ${why}`)
        await sj.markRegistrationNote(reg.id, `[${tag}자동화] ${why}`).catch(() => undefined)
        writeSummary(summary)
        return
      }
      const done = await sj
        .markRegistrationDone(
          reg,
          `[${tag}자동화] ${insurer.name} 고객등록 완료 — 동의서 팩스 승인 후 고객등록만 진행(registerOnly)`,
          insurer.key
        )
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
      return
    }

    if (!session.consentOnly && !session.submitted) {
      logger.warn(`[${insurer.name}] 최종 제출이 완료되지 않아 팩스 발송·완료 처리를 진행하지 않습니다.`)
      writeSummary(summary)
      return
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
      } else {
        const done = await sj
          .markRegistrationDone(
            reg,
            `[${tag}자동화] ${insurer.name} 고객등록 완료 · ${savedNote}`,
            insurer.key
          )
          .catch((): MarkResult => ({ ok: false, error: '완료 처리 실패' }))
        summary.rowDone = done.rowDone
        if (!done.ok) logger.error(`[${insurer.name}] 완료 처리 실패: ${maskSensitive(done.error ?? '알 수 없는 오류')}`)
      }
      writeSummary(summary)
      return
    }

    // 다른 PC 가 이어받았으면 같은 동의서를 두 번 보내지 않는다.
    if (!(await ctx.lease.confirm())) {
      summary.faxStatus = 'skipped_other_pc'
      logger.warn(`[${insurer.name}] 이 PC 차례가 아니어서 팩스를 보내지 않았습니다 — 동의서 PDF: ${stampedPath}`)
      writeSummary(summary)
      return
    }

    // 팩스 발송 — 솔라피(send-claim-fax 엣지함수) 또는 엔팩스(PC 크롬 웹 발송).
    // 목적지 FAX 는 솔라피는 서버가, 엔팩스는 보험사 공식 접수 FAX 표시값으로 정한다.
    const faxSenderLabel = cfg.faxMode === 'enfax' ? '엔팩스' : '솔라피'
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
      return
    }
    const fax = gate.result
    if (!fax) {
      summary.faxStatus = 'failed'
      writeSummary(summary)
      return
    }
    if (!fax.ok) {
      summary.faxStatus = 'failed'
      const msg = maskSensitive(fax.error ?? '알 수 없는 오류')
      logger.error(`[${insurer.name}] ${faxSenderLabel} 팩스 ${fax.unconfirmed ? '발송 확인 필요' : '발송 실패'}: ${msg}`)
      await sj
        .markRegistrationNote(
          reg.id,
          buildRegistrationFaxFailureNote({
            tag: `${tag}자동화`,
            prefix: session.consentOnly ? '' : `${insurer.name} 고객등록은 완료됐지만 `,
            senderLabel: faxSenderLabel,
            fax: displayFax,
            detail: msg,
            unconfirmed: fax.unconfirmed === true
          })
        )
        .catch(() => undefined)
      writeSummary(summary)
      return
    }
    summary.faxStatus = 'sent'
    if (cfg.faxMode === 'enfax') {
      logger.info(`[${insurer.name}] 엔팩스 팩스 발송 완료 — ${insurer.target}${displayFax ? ` → ${displayFax}` : ''}`)
    } else {
      logger.info(
        `[${insurer.name}] 솔라피 팩스 접수 완료 — ${insurer.target}${displayFax ? ` → ${displayFax}` : ''} (접수ID ${fax.submissionId ?? '-'})`
      )
    }

    const marked = await sj.markConsentFaxed(reg.id, insurer.key).catch(() => ({ ok: false, error: '팩스 접수 표시 실패' }))
    if (!marked.ok) {
      logger.error(
        `${maskSensitive(marked.error ?? '팩스 접수 표시 실패')} — 팩스는 이미 접수됐습니다. 워커를 다시 켜기 전에 SJ 앱에서 이 요청의 서명을 지워 주세요(중복 발송 방지).`
      )
    }
    if (session.consentOnly) {
      if (marked.ok) {
        logger.info(
          `[${insurer.name}] SJ 앱에 승인 대기로 표시하고 저장된 고객 서명을 지웠습니다. ${insurer.name} 승인 뒤 고객등록을 진행해 주세요.`
        )
      }
      writeSummary(summary)
      return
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
  } catch (e) {
    const msg = maskSensitive(e instanceof Error ? e.message : String(e))
    summary.error = msg
    logger.error(`[${insurer.name}] 처리 실패: ${msg}`)
    if (!cfg.dryRun) {
      await sj
        .markRegistrationNote(reg.id, `[${tag}자동화] 처리 실패 — ${msg}`)
        .catch(() => undefined)
    }
    writeSummary(summary)
  }
}

async function runOnce(ctx: WorkerContext, seen: Set<string>, held: Map<string, string> = new Map()): Promise<number> {
  const { cfg, logger, sj, targets } = ctx
  let hadError = false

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
    const fresh = regs.filter(
      (r) => !seen.has(compositeKey(insurer.key, r.id, r.registerRequestedAt ? 'register' : 'consent'))
    )
    if (fresh.length === 0) {
      logger.debug(`[${insurer.name}] 대기 ${regs.length}건은 이번 세션에서 이미 처리(또는 시도)했습니다.`)
      continue
    }
    const registerOnlyRun = isRegisterOnlyRun(runnable.flow, cfg.registerOnly)

    for (const reg of fresh) {
      // 팩스 승인 뒤 [고객등록 진행] 이 눌린 요청(register_requested_at)은 앞서 동의서 단계를 처리했어도 다시 집는다.
      const ck = compositeKey(insurer.key, reg.id, reg.registerRequestedAt ? 'register' : 'consent')
      let lookup: PreConsentLookup
      try {
        lookup = await sj.fetchPreConsent(reg, insurer.key)
      } catch (e) {
        lookup = { status: 'invalid', reason: e instanceof Error ? e.message : String(e) }
      }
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
      if (!(await ctx.lease.begin())) return hadError ? 1 : 0
      seen.add(ck)
      try {
        await processRegistration(ctx, runnable, reg, lookup, writeSummaryFor)
      } finally {
        await ctx.lease.end()
      }
    }
  }

  // 보험금 청구 엔팩스 대기열 (enfax_fax_queue · kind='claim') — KB_FAX_MODE=enfax 일 때만.
  // 두 PC 가 동시에 돌아도 DB 함수가 pending 1건을 원자적으로 선점하므로 같은 건을 두 번 보내지 않는다.
  if (cfg.faxMode === 'enfax') {
    try {
      const q = await runEnfaxClaimQueueOnce({ cfg, gateway: ctx.queue, logger })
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
    console.error(`[KB] 설정 오류: ${msg}`)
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
  if (args.registerOnlyFlag || cfg.registerOnly) {
    logger.info('고객등록만(registerOnly) 실행 — 동의서 PDF·팩스 발송을 생략합니다. [KB 승인됨 · 고객등록 진행]이 눌린 요청만 처리합니다.')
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

  let connected: { sj: SjClient; userId: string | null }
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
      'SJ-OS 로그인은 됐지만 직원 ID(staff_id)를 확인하지 못했습니다 — 본인 요청만 처리할 수 없어 임춥니다.'
    )
    return { ctx: null, args, codes: 3 }
  }
  logger.info(`SJ-OS 연결 완료 (직원 ID ${connected.userId.slice(0, 8)}…)`)
  logger.info('회원별 격리 — 이 계정으로 올라온 고객등록 요청과 이 계정 폰으로 받은 OTP 만 처리합니다.')
  logger.info(`처리 대상 보험사 ${targets.length}곳: ${targets.map((t) => t.insurer.name).join(', ')}`)

  const lease = createWorkerLease({
    store: connected.sj,
    name: cfg.workerName,
    staffId: connected.userId,
    dryRun: cfg.dryRun,
    logger
  })
  const queue = enfaxQueueGatewayFrom(connected.sj)
  return { ctx: { cfg, logger, sj: connected.sj, lease, queue, targets }, args, codes: null }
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

    logger.info(`상주 모드(--watch) — ${Math.round(ctx.cfg.pollIntervalMs / 1000)}초마다 확인합니다. 멈추려면 Ctrl+C.`)
    while (!stopping) {
      if (await lease.myTurn()) await runOnce(ctx, seen, held)
      if (stopping) break
      await pause(ctx.cfg.pollIntervalMs)
    }
  } finally {
    await lease.release()
  }
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  main().catch((e) => {
    console.error(`[KB] 치명 오류: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
    process.exitCode = 1
  })
}

export { parseCliArgs, processRegistration, runOnce }

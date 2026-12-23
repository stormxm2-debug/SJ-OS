import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { PreConsent } from '../../../src/renderer/src/services/insurance-claim/registrationPreConsent'
import { describeConfig, loadConfig, loadDotEnvFile, type WorkerConfig } from './config'
import { createLogger, maskName, maskSensitive, type Logger } from './logger'
import {
  connectSjClient,
  consentHoldReason,
  KB_CONSENT_FAX,
  KB_CONSENT_TARGET,
  type KbRegistration,
  type PreConsentLookup,
  type SjClient
} from './sjClient'
import {
  isLiveRunBlocked,
  KB_DRY_RUN_ONLY_MESSAGE,
  KbFlowInvalidError,
  KbFlowMissingError,
  loadKbFlow,
  type KbFlow
} from './kbFlow'
import { runKbSession } from './kbRunner'
import { stampConsentPdfFile, type StampConsentResult } from './pdfStamp'

/**
 * KB손해보험 고객등록 자동화 워커 — 메인 루프.
 *
 *   SJ-OS customer_registrations(KB손해보험 대기) 중 SJ 앱에서 고객 서명을 받은 건 감지
 *   → otp_codes 에서 실시간 OTP 읽기
 *   → KB스마트비서 로그인(저장 세션/ID·비번) · OTP 입력
 *   → 3쪽 동의서 PDF 출력 → 그 고객의 동의 항목·서명·서명한 날짜 자동 채움
 *   → (DRY_RUN=false 일 때만) 솔라피 팩스(0505-136-4943) → 'KB 승인 대기' 표시
 *
 * KB 는 팩스를 승인한 뒤에 고객등록을 받으므로, downloadConsentPdf.beforeRegister 흐름은 여기서 끝난다.
 * 그 외 흐름은 예전처럼 고객정보 입력 → 제출 → 팩스 → 완료 처리까지 한 번에 한다.
 *
 * 실행: node dist/index.js --watch | --once [--dry-run] [--verbose]
 */

interface CliArgs {
  mode: 'watch' | 'once'
  dryRunFlag: boolean
  verbose: boolean
}

function parseCliArgs(argv: string[]): CliArgs {
  const dryRunFlag = argv.includes('--dry-run')
  const verbose = argv.includes('--verbose') || argv.includes('-v')
  const once = argv.includes('--once')
  const watch = argv.includes('--watch')
  return { mode: once && !watch ? 'once' : 'watch', dryRunFlag, verbose }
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

interface WorkerContext {
  cfg: WorkerConfig
  logger: Logger
  flow: KbFlow
  sj: SjClient
}

interface ProcessSummary {
  at: string
  dryRun: boolean
  registrationId: string
  stepsDone: string[]
  filledFields: string[]
  missingValueFields: string[]
  notFoundSelectors: string[]
  stamp?: {
    outputPath: string
    pageCount: number
    counts: StampConsentResult['counts']
    dateValues: StampConsentResult['dateValues']
    signatureIncluded: boolean
  }
  submitted: boolean
  submitSkipped: boolean
  fax: 'skipped_dry_run' | 'sent' | 'failed' | 'not_attempted'
  rowDone?: boolean
  error?: string
}

async function processRegistration(
  ctx: WorkerContext,
  reg: KbRegistration,
  consent: PreConsent,
  writeSummary: (s: ProcessSummary) => void
): Promise<void> {
  const { cfg, logger, flow, sj } = ctx
  const summary: ProcessSummary = {
    at: new Date().toISOString(),
    dryRun: cfg.dryRun,
    registrationId: reg.id,
    stepsDone: [],
    filledFields: [],
    missingValueFields: [],
    notFoundSelectors: [],
    submitted: false,
    submitSkipped: false,
    fax: cfg.dryRun ? 'skipped_dry_run' : 'not_attempted'
  }

  logger.info(`KB 고객등록 처리 시작 — 등록ID ${reg.id} · 고객 ${maskName(reg.customerName)} · 보험사 ${reg.insurers.join(', ')}`)

  const rrnDigits = String(reg.customer?.rrn ?? '').replace(/\D/g, '')
  if (rrnDigits.length === 13) {
    logger.secret(rrnDigits, '[주민번호]')
    logger.secret(rrnDigits.slice(6), '[주민번호]')
  }

  let stampedPath: string | null = null

  try {
    const session = await runKbSession({
      flow,
      config: cfg,
      customer: {
        name: reg.customerName || reg.customer?.name || '',
        rrn: reg.customer?.rrn,
        phone: reg.customer?.phone,
        address: reg.customer?.address,
        email: reg.customer?.email
      },
      logger,
      otpProvider: async (sinceIso: string) => {
        const r = await sj.waitForFreshOtp({ sinceIso, timeoutMs: cfg.otpTimeoutMs })
        return r ? r.code : null
      },
      beforeSubmit: async (rawPdfPath: string) => {
        // 최종 제출 전에 13슬롯을 채운 동의서 PDF 를 먼저 만들어 검증한다.
        const outName = `KB고객등록동의서_${sanitizeFilenamePart(reg.customerName)}_${timestampForFile()}${cfg.dryRun ? '_DRYRUN' : ''}.pdf`
        stampedPath = join(cfg.outDir, outName)
        const stamp = await stampConsentPdfFile(rawPdfPath, stampedPath, {
          // 고객이 서명한 날짜·동의한 항목·본인 서명만 넣는다.
          date: new Date(consent.signedAt),
          agreedItems: consent.agreedItems,
          signerName: consent.signerName,
          signaturePng: new Uint8Array(Buffer.from(consent.signatureDataUrl.split(',')[1], 'base64')),
          fontPath: cfg.fontPath
        })
        summary.stamp = {
          outputPath: stampedPath,
          pageCount: stamp.pageCount,
          counts: stamp.counts,
          dateValues: stamp.dateValues,
          signatureIncluded: stamp.signatureIncluded
        }
        logger.info(
          `3쪽 동의서 자동 채움 완료 — ${stamp.pageCount}쪽 · V체크 ${stamp.counts.check}곳 · 작성일 ` +
            `${stamp.dateValues.registrationYYYY}/${stamp.dateValues.registrationMM}/${stamp.dateValues.registrationDD} · ` +
            `서명 ${stamp.signatureIncluded ? '포함' : '없음'} → ${stampedPath}`
        )
        if (stamp.warning) logger.warn(stamp.warning)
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
        `[DRY_RUN] 종료 — ${session.consentOnly ? '' : 'KB 최종 제출 건너뜀 · '}솔라피 팩스 발송 건너뜀(대상 ${KB_CONSENT_TARGET} → ${KB_CONSENT_FAX}) · 상태 변경 안 함. ` +
          `생성된 PDF: ${stampedPath ?? '없음'}`
      )
      writeSummary(summary)
      return
    }

    if (!session.consentOnly && !session.submitted) {
      logger.warn('KB 최종 제출이 완료되지 않아 팩스 발송·완료 처리를 진행하지 않습니다.')
      writeSummary(summary)
      return
    }
    if (!stampedPath) {
      throw new Error('채워진 동의서 PDF 경로가 없습니다.')
    }

    // 솔라피 팩스 발송 — 목적지 0505-136-4943 은 send-claim-fax 서버가 화이트리스트로 정한다.
    const pdfBytes = new Uint8Array(readFileSync(stampedPath))
    const fax = await sj.sendConsentFaxSolapi({
      pdfBytes,
      fileName: basename(stampedPath),
      customerId: reg.customerId,
      customerName: reg.customerName,
      note: 'KB손해보험 고객등록 3쪽 동의서'
    })
    if (!fax.ok) {
      summary.fax = 'failed'
      const msg = maskSensitive(fax.error ?? '알 수 없는 오류')
      logger.error(`솔라피 팩스 발송 실패: ${msg}`)
      await sj
        .markRegistrationNote(
          reg.id,
          `[KB자동화] ${session.consentOnly ? '' : 'KB 고객등록은 완료됐지만 '}동의서 팩스 발송 실패 — 직접 팩스(${KB_CONSENT_FAX})로 보내주세요: ${msg}`
        )
        .catch(() => undefined)
      writeSummary(summary)
      return
    }
    summary.fax = 'sent'
    logger.info(`솔라피 팩스 접수 완료 — ${KB_CONSENT_TARGET} → ${KB_CONSENT_FAX} (접수ID ${fax.submissionId ?? '-'})`)

    const marked = await sj.markConsentFaxed(reg.id).catch(() => ({ ok: false, error: '팩스 접수 표시 실패' }))
    if (!marked.ok) {
      logger.error(
        `${maskSensitive(marked.error ?? '팩스 접수 표시 실패')} — 팩스는 이미 접수됐습니다. 워커를 다시 켜기 전에 SJ 앱에서 이 요청의 서명을 지워 주세요(중복 발송 방지).`
      )
    }
    if (session.consentOnly) {
      if (marked.ok) logger.info('SJ 앱에 KB 승인 대기로 표시하고 저장된 고객 서명을 지웠습니다. KB 승인 뒤 고객등록을 진행해 주세요.')
      writeSummary(summary)
      return
    }

    const done = await sj.markRegistrationDone(
      reg,
      `[KB자동화] KB손해보험 고객등록 완료 · 동의서 팩스 ${KB_CONSENT_FAX} 접수`
    )
    summary.rowDone = done.rowDone
    if (!done.ok) {
      logger.error(`완료 처리 실패: ${maskSensitive(done.error ?? '알 수 없는 오류')}`)
    } else if (done.rowDone === false) {
      logger.info(
        `이 요청에는 다른 보험사(${(done.otherInsurers ?? []).join(', ')})가 함께 있어 전체 완료 처리 대신 메모만 남겼습니다.`
      )
    } else {
      logger.info('SJ-OS 고객등록 완료 처리 완료 (고객 보험사 반영 + 상태 done)')
    }
    writeSummary(summary)
  } catch (e) {
    const msg = maskSensitive(e instanceof Error ? e.message : String(e))
    summary.error = msg
    logger.error(`처리 실패: ${msg}`)
    if (!cfg.dryRun) {
      await sj
        .markRegistrationNote(reg.id, `[KB자동화] 처리 실패 — ${msg}`)
        .catch(() => undefined)
    }
    writeSummary(summary)
  }
}

async function runOnce(ctx: WorkerContext, seen: Set<string>, held: Map<string, string> = new Map()): Promise<number> {
  const { cfg, logger, sj } = ctx
  let regs: KbRegistration[]
  try {
    regs = await sj.fetchPendingKbRegistrations()
  } catch (e) {
    logger.error(`대기 목록 조회 실패: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
    return 1
  }
  const fresh = regs.filter((r) => !seen.has(r.id))
  if (regs.length === 0) {
    logger.info('KB손해보험 고객등록 대기 없음')
    return 0
  }
  if (fresh.length === 0) {
    logger.debug(`대기 ${regs.length}건은 이번 세션에서 이미 처리(또는 시도)했습니다.`)
    return 0
  }
  const summaries: ProcessSummary[] = []
  const writeSummary = (s: ProcessSummary): void => {
    summaries.push(s)
    const dir = join(cfg.logDir, 'summaries')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    const file = join(dir, `summary_${s.registrationId}_${timestampForFile(new Date(s.at))}.json`)
    writeFileSync(file, JSON.stringify(s, null, 2), 'utf8')
    logger.info(`요약 저장: ${file}`)
  }

  for (const reg of fresh) {
    let lookup: PreConsentLookup
    try {
      lookup = await sj.fetchPreConsent(reg)
    } catch (e) {
      lookup = { status: 'invalid', reason: e instanceof Error ? e.message : String(e) }
    }
    if (lookup.status !== 'ok') {
      // 서명이 들어올 때까지 KB 에 접속하지 않는다. 같은 이유는 한 번만 알린다.
      const reason = maskSensitive(consentHoldReason(lookup) ?? '')
      if (held.get(reg.id) !== reason) logger.info(`${maskName(reg.customerName)} · 등록ID ${reg.id} — ${reason}`)
      held.set(reg.id, reason)
      continue
    }
    seen.add(reg.id)
    await processRegistration(ctx, reg, lookup.consent, writeSummary)
  }
  return 0
}

async function buildContext(): Promise<{ ctx: WorkerContext | null; args: CliArgs; codes: number | null }> {
  const args = parseCliArgs(process.argv.slice(2))
  const baseDir = resolve(__dirname, '..')
  loadDotEnvFile(join(baseDir, '.env'))
  const cfg = loadConfig(process.env, { baseDir, forceDryRun: args.dryRunFlag })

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

  logger.info('KB 고객등록 자동화 워커 시작 — ' + describeConfig(cfg))
  if (cfg.dryRun) logger.info('안전 스위치 DRY_RUN=true — 실제 제출·팩스·상태변경은 절대 하지 않습니다.')

  let flow: KbFlow
  try {
    flow = loadKbFlow(cfg.flowPath)
  } catch (e) {
    if (e instanceof KbFlowMissingError || e instanceof KbFlowInvalidError) {
      logger.error(e.message)
      return { ctx: null, args, codes: 2 }
    }
    throw e
  }

  if (isLiveRunBlocked(flow, cfg.dryRun)) {
    logger.error(KB_DRY_RUN_ONLY_MESSAGE)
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
  logger.info(`SJ-OS 연결 완료 (직원 ID ${connected.userId ? connected.userId.slice(0, 8) + '…' : '알 수 없음'})`)

  return { ctx: { cfg, logger, flow, sj: connected.sj }, args, codes: null }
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

  if (args.mode === 'once') {
    process.exitCode = await runOnce(ctx, seen)
    return
  }

  let stopping = false
  process.on('SIGINT', () => {
    stopping = true
    ctx.logger.info('종료 신호(SIGINT) — 다음 확인에서 멈춥니다.')
  })
  ctx.logger.info(`상주 모드(--watch) — ${Math.round(ctx.cfg.pollIntervalMs / 1000)}초마다 확인합니다. 멈추려면 Ctrl+C.`)
  while (!stopping) {
    await runOnce(ctx, seen, held)
    if (stopping) break
    await sleep(ctx.cfg.pollIntervalMs)
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error(`[KB] 치명 오류: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
    process.exitCode = 1
  })
}

export { parseCliArgs, processRegistration, runOnce }

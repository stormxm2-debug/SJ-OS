import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EnfaxConfig, FaxMode, WorkerConfig } from './config'
import { clipEnfaxTitle, digitsOnly, sendEnfaxFax, type EnfaxSendResult } from './enfaxSender'
import type { EnfaxOtpRelay } from './enfaxOtpRelay'
import type { ScreenHelper } from './screenAgent'
import { maskName, maskSensitive, type Logger } from './logger'

/**
 * 보험금 청구 엔팩스 대기열 워커 — `enfax_fax_queue` 의 `kind='claim'` · `status='pending'` 건을
 * 집어가서 www.enfax.com 으로 보낸다(PC 의 크롬, 기존 enfaxSender.ts 재사용).
 *
 *  - ③ 보험금 청구 Step 4 [📠 엔팩스로 보내기] 가 대기열에 넣은 PDF 를 집어간다.
 *  - 선점은 DB 함수 `enfax_fax_queue_claim` 이 `FOR UPDATE SKIP LOCKED` 로 원자적으로 처리한다 —
 *    두 워커(두 PC)가 동시에 돌아도 같은 건을 두 번 보내지 않는다.
 *  - 성공: status='sent' · sent_at(서버 시각) / 실패: status='failed' · result_note(마스킹한 짧은 이유).
 *  - 안전 기본값 유지:
 *      · KB_FAX_MODE=enfax 일 때만 대기열을 본다(none·solapi 면 아무것도 하지 않는다).
 *      · DRY_RUN=true 이면 선점·상태변경·발송 없이 pending 건을 내려받아 out/ 에 미리보기만 저장.
 *      · ENFAX_CONFIRM_BEFORE_SEND=true(기본)이면 enfaxSender 가 [팩스보내기]를 누르지 않고 사람을 기다린다.
 *  - 비밀번호·OTP·주민번호는 로그와 result_note 에 절대 남기지 않는다(maskSensitive + 비밀값 치환).
 *  - 고객등록(kind='registration')은 기존 경로(index.ts 의 KB_FAX_MODE=enfax 자동 발송)가 그대로 맡는다.
 */

export type EnfaxQueueKind = 'claim' | 'registration'
export type EnfaxQueueStatus = 'pending' | 'processing' | 'sent' | 'failed' | 'canceled'
export type EnfaxQueueFinishStatus = 'sent' | 'failed' | 'canceled'

export interface EnfaxQueueItem {
  id: string
  kind: EnfaxQueueKind
  customerName: string | null
  insurerName: string
  faxNumber: string
  filePath: string
  fileName: string | null
  status: EnfaxQueueStatus
  requestedBy: string | null
  claimedByWorker: string | null
  resultNote: string | null
  createdAt: string | null
  updatedAt: string | null
  sentAt: string | null
}

/** 대기열 접근 추상화 — 실제 구현은 sjClient(Supabase), 테스트는 가짜 객체를 넣는다. */
export interface EnfaxQueueGateway {
  /** 대기(pending) 목록 — DRY_RUN 미리보기용. 상태를 바꾸지 않는다. */
  listPending(kind: EnfaxQueueKind, limit: number): Promise<EnfaxQueueItem[]>
  /** pending 1건을 원자적으로 processing 선점. 없으면 null. */
  claimNext(kind: EnfaxQueueKind, workerName: string): Promise<EnfaxQueueItem | null>
  /** 비공개 Storage(claim-fax)에서 PDF 내려받기. 실패 시 null. */
  downloadFile(filePath: string): Promise<Uint8Array | null>
  /** processing 행을 sent/failed/canceled 로 마감. 실제로 바뀌면 true. */
  finish(id: string, status: EnfaxQueueFinishStatus, resultNote: string): Promise<boolean>
}

export interface EnfaxClaimQueueCfg {
  dryRun: boolean
  faxMode: FaxMode
  enfax: EnfaxConfig
  outDir: string
  logDir: string
  workerName: string
  browserChannel: string
  headless: boolean
}

export interface EnfaxClaimQueueRunOptions {
  cfg: EnfaxClaimQueueCfg
  gateway: EnfaxQueueGateway
  logger: Logger
  /** 엔팩스 발송 함수 주입(테스트용). 기본 sendEnfaxFax */
  sendEnfax?: (args: Parameters<typeof sendEnfaxFax>[0]) => Promise<EnfaxSendResult>
  /** 엔팩스 보안로그인 인증번호 자동 입력(문자 릴레이) — 없으면 사람이 직접 입력한다 */
  otpRelay?: EnfaxOtpRelay | null
  /** 막힌 화면을 AI 에게 물어보는 입구 — 없으면 정해진 순서로만 진행한다 */
  screenHelper?: ScreenHelper | null
  /** 한 번에 처리할 최대 건수(기본 5) */
  maxItems?: number
  now?: () => Date
}

export interface EnfaxClaimQueueItemResult {
  id: string
  insurerName: string
  faxNumber: string
  outcome: 'sent' | 'failed' | 'dry_run' | 'dry_run_failed'
  note?: string
}

export interface EnfaxClaimQueueRunSummary {
  at: string
  dryRun: boolean
  faxMode: FaxMode
  /** 이번 확인에서 대기열 자체를 보지 않은 경우의 이유 */
  skipped?: 'mode_none' | 'not_enfax'
  claimed: number
  sent: number
  failed: number
  dryRunPending: number
  items: EnfaxClaimQueueItemResult[]
  error?: string
}

export const ENFAX_QUEUE_BATCH_LIMIT = 5
export const ENFAX_QUEUE_RESULT_NOTE_MAX = 300

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  return s ? s : null
}

/** DB 행(snake_case) → 워커 모델. 이미 camelCase 로 온 값도 받아 준다. */
export function mapEnfaxQueueRow(row: Record<string, unknown>): EnfaxQueueItem {
  const pick = (snake: string, camel: string): unknown => (row[snake] !== undefined ? row[snake] : row[camel])
  return {
    id: String(pick('id', 'id') ?? ''),
    kind: (str(pick('kind', 'kind')) ?? 'claim') as EnfaxQueueKind,
    customerName: str(pick('customer_name', 'customerName')),
    insurerName: String(pick('insurer_name', 'insurerName') ?? '').trim(),
    faxNumber: String(pick('fax_number', 'faxNumber') ?? '').trim(),
    filePath: String(pick('file_path', 'filePath') ?? '').trim(),
    fileName: str(pick('file_name', 'fileName')),
    status: (str(pick('status', 'status')) ?? 'pending') as EnfaxQueueStatus,
    requestedBy: str(pick('requested_by', 'requestedBy')),
    claimedByWorker: str(pick('claimed_by_worker', 'claimedByWorker')),
    resultNote: str(pick('result_note', 'resultNote')),
    createdAt: str(pick('created_at', 'createdAt')),
    updatedAt: str(pick('updated_at', 'updatedAt')),
    sentAt: str(pick('sent_at', 'sentAt'))
  }
}

function sanitizeFilenamePart(raw: string | null | undefined, fallback: string): string {
  const s = String(raw ?? '')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '')
    .replace(/\s+/g, '')
    .trim()
    .slice(0, 30)
  return s || fallback
}

function timestampForFile(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/** out/ 에 저장할 파일 이름 — 예: `삼성화재보험금청구서_홍길동_20261224_170001.pdf` */
export function buildClaimFaxOutFilename(item: Pick<EnfaxQueueItem, 'insurerName' | 'customerName'>, d: Date, dryRun = false): string {
  const insurer = sanitizeFilenamePart(item.insurerName, '보험사')
  const name = sanitizeFilenamePart(item.customerName, '고객')
  return `${insurer}보험금청구서_${name}_${timestampForFile(d)}${dryRun ? '_DRYRUN' : ''}.pdf`
}

/** 엔팩스 발송 문서 제목(30자 제한) — 예: `삼성화재 보험금청구서` */
export function buildClaimFaxSubject(insurerName: string): string {
  return clipEnfaxTitle(`${String(insurerName ?? '').trim() || '보험사'} 보험금청구서`)
}

/**
 * result_note 로 저장할 문구 정리 — 로그인 비밀번호 등 비밀값을 지우고 민감정보 패턴을 마스킹한 뒤
 * 한 줄로 접어 300자 이내로 자른다. DB(요청자 화면)·로그 어디에도 비밀번호가 남지 않게 한다.
 */
export function sanitizeResultNote(raw: unknown, secrets: readonly (string | null | undefined)[] = []): string {
  let out = String(raw ?? '')
  for (const s of secrets) {
    const v = String(s ?? '')
    if (v.length >= 4) out = out.split(v).join('[비밀값]')
  }
  out = maskSensitive(out)
  return out.replace(/\s+/g, ' ').trim().slice(0, ENFAX_QUEUE_RESULT_NOTE_MAX)
}

/** 이 설정에서 대기열을 볼지 — enfax 모드가 아니면 이유를 돌려준다. */
export function enfaxQueueSkipReason(cfg: Pick<EnfaxClaimQueueCfg, 'faxMode'>): 'mode_none' | 'not_enfax' | null {
  if (cfg.faxMode === 'enfax') return null
  return cfg.faxMode === 'none' ? 'mode_none' : 'not_enfax'
}

interface InternalContext {
  cfg: EnfaxClaimQueueCfg
  gateway: EnfaxQueueGateway
  logger: Logger
  sendEnfax: (args: Parameters<typeof sendEnfaxFax>[0]) => Promise<EnfaxSendResult>
  otpRelay: EnfaxOtpRelay | null
  screenHelper: ScreenHelper | null
  secrets: Array<string | null | undefined>
  now: () => Date
}

async function finishSafe(
  ctx: InternalContext,
  item: EnfaxQueueItem,
  status: EnfaxQueueFinishStatus,
  note: string
): Promise<boolean> {
  const clean = sanitizeResultNote(note, ctx.secrets)
  try {
    const ok = await ctx.gateway.finish(item.id, status, clean)
    if (!ok) {
      ctx.logger.warn(
        `[청구 팩스 대기열] 상태를 바꾸지 못했습니다 — 이미 처리됐거나(중복 마감) 선점 상태가 아닙니다: ${item.id.slice(0, 8)}…`
      )
    }
    return ok
  } catch (e) {
    ctx.logger.error(
      `[청구 팩스 대기열] 상태 저장 실패 — ${maskSensitive(e instanceof Error ? e.message : String(e))}`
    )
    return false
  }
}

async function processClaimItem(ctx: InternalContext, item: EnfaxQueueItem): Promise<EnfaxClaimQueueItemResult> {
  const { cfg, logger } = ctx
  const base = {
    id: item.id,
    insurerName: item.insurerName,
    faxNumber: digitsOnly(item.faxNumber)
  }
  const label = `청구 팩스 ${item.insurerName || '보험사'} · ${maskName(item.customerName)} · ${item.id.slice(0, 8)}…`

  try {
    const faxDigits = digitsOnly(item.faxNumber)
    if (faxDigits.length < 8) {
      const note = '수신 FAX 번호가 없거나 형식이 맞지 않아 엔팩스로 보내지 않았습니다.'
      logger.error(`[${label}] ${note}`)
      await finishSafe(ctx, item, 'failed', note)
      return { ...base, outcome: 'failed', note }
    }
    if (!existsSync(cfg.outDir)) mkdirSync(cfg.outDir, { recursive: true })

    const bytes = await ctx.gateway.downloadFile(item.filePath)
    if (!bytes || bytes.byteLength === 0) {
      const note = '청구서 PDF 를 보관함에서 내려받지 못했습니다. PDF 저장으로 다시 보내 주세요.'
      logger.error(`[${label}] ${note}`)
      await finishSafe(ctx, item, 'failed', note)
      return { ...base, outcome: 'failed', note }
    }

    const pdfPath = join(cfg.outDir, buildClaimFaxOutFilename(item, ctx.now()))
    writeFileSync(pdfPath, bytes)

    const subject = buildClaimFaxSubject(item.insurerName)
    logger.info(
      `[${label}] 엔팩스 발송 시작 — ${item.insurerName} → ${faxDigits} · ${Math.round(bytes.byteLength / 1024)}KB · ${pdfPath}`
    )
    const res = await ctx.sendEnfax({
      pdfPath,
      receiverNumber: faxDigits,
      receiverName: item.insurerName || '보험사',
      subject,
      title: subject,
      config: cfg.enfax,
      logDir: cfg.logDir,
      browserChannel: cfg.browserChannel,
      headless: cfg.headless,
      otpRelay: ctx.otpRelay,
      screenHelper: ctx.screenHelper,
      privateWords: [item.customerName ?? ''],
      logger
    })

    if (res.ok) {
      const note = sanitizeResultNote(res.detail || '엔팩스 발송 완료', ctx.secrets)
      logger.info(`[${label}] 엔팩스 발송 완료 — ${item.insurerName} → ${faxDigits}`)
      await finishSafe(ctx, item, 'sent', note || '엔팩스 발송 완료')
      return { ...base, outcome: 'sent', note }
    }

    const note = sanitizeResultNote(res.detail || '엔팩스 발송에 실패했습니다.', ctx.secrets)
    logger.error(`[${label}] 엔팩스 발송 실패: ${note}`)
    await finishSafe(ctx, item, 'failed', note)
    return { ...base, outcome: 'failed', note }
  } catch (e) {
    const note = sanitizeResultNote(e instanceof Error ? e.message : String(e), ctx.secrets)
    logger.error(`[${label}] 처리 실패: ${note}`)
    await finishSafe(ctx, item, 'failed', note || '처리 중 오류가 발생했습니다.')
    return { ...base, outcome: 'failed', note }
  }
}

/**
 * 대기열 1회 확인.
 *  - KB_FAX_MODE != enfax → 아무것도 하지 않고 skipped 를 돌려준다(대기열을 건드리지 않는다).
 *  - DRY_RUN=true → pending 건을 내려받아 out/ 에 미리보기 PDF 만 저장(선점·상태변경·발송 없음).
 *  - 실전 → pending 건을 하나씩 원자적으로 선점해 엔팩스로 보내고 sent/failed 로 마감.
 */
export async function runEnfaxClaimQueueOnce(opts: EnfaxClaimQueueRunOptions): Promise<EnfaxClaimQueueRunSummary> {
  const now = opts.now ?? (() => new Date())
  const summary: EnfaxClaimQueueRunSummary = {
    at: now().toISOString(),
    dryRun: opts.cfg.dryRun,
    faxMode: opts.cfg.faxMode,
    claimed: 0,
    sent: 0,
    failed: 0,
    dryRunPending: 0,
    items: []
  }
  const skip = enfaxQueueSkipReason(opts.cfg)
  if (skip) {
    summary.skipped = skip
    return summary
  }

  const ctx: InternalContext = {
    cfg: opts.cfg,
    gateway: opts.gateway,
    logger: opts.logger,
    sendEnfax: opts.sendEnfax ?? sendEnfaxFax,
    otpRelay: opts.otpRelay ?? null,
    screenHelper: opts.screenHelper ?? null,
    secrets: [opts.cfg.enfax.loginPassword],
    now
  }
  if (opts.cfg.enfax.loginPassword) opts.logger.secret(opts.cfg.enfax.loginPassword, '[엔팩스 비밀번호]')
  const limit = Math.max(1, opts.maxItems ?? ENFAX_QUEUE_BATCH_LIMIT)

  if (opts.cfg.dryRun) {
    // DRY_RUN — 대기열의 상태를 바꾸지 않는다(선점 ✗). pending 건만 미리보기 PDF 로 저장한다.
    let pending: EnfaxQueueItem[]
    try {
      pending = await opts.gateway.listPending('claim', limit)
    } catch (e) {
      const msg = maskSensitive(e instanceof Error ? e.message : String(e))
      summary.error = msg
      opts.logger.error(`[청구 팩스 대기열] 대기 목록 조회 실패: ${msg}`)
      return summary
    }
    summary.dryRunPending = pending.length
    for (const item of pending) {
      const base = { id: item.id, insurerName: item.insurerName, faxNumber: digitsOnly(item.faxNumber) }
      try {
        if (!existsSync(opts.cfg.outDir)) mkdirSync(opts.cfg.outDir, { recursive: true })
        const bytes = await opts.gateway.downloadFile(item.filePath)
        if (!bytes || bytes.byteLength === 0) {
          opts.logger.warn(
            `[DRY_RUN] [청구 팩스 대기열] ${item.insurerName} · ${maskName(item.customerName)} — PDF 를 내려받지 못해 미리보기를 건너뜁니다.`
          )
          summary.items.push({ ...base, outcome: 'dry_run_failed' })
          continue
        }
        const pdfPath = join(opts.cfg.outDir, buildClaimFaxOutFilename(item, now(), true))
        writeFileSync(pdfPath, bytes)
        opts.logger.info(
          `[DRY_RUN] [청구 팩스 대기열] ${item.insurerName} → ${base.faxNumber} · ${maskName(item.customerName)} — 엔팩스로 보내지 않고 PDF만 저장: ${pdfPath}`
        )
        summary.items.push({ ...base, outcome: 'dry_run' })
      } catch (e) {
        opts.logger.warn(
          `[DRY_RUN] [청구 팩스 대기열] ${item.insurerName} 미리보기 실패: ${maskSensitive(e instanceof Error ? e.message : String(e))}`
        )
        summary.items.push({ ...base, outcome: 'dry_run_failed' })
      }
    }
    if (pending.length === 0) opts.logger.debug('[청구 팩스 대기열] DRY_RUN — 대기 중인 보험금 청구 팩스가 없습니다.')
    return summary
  }

  // 실전 — 원자적 선점 → 다운로드 → enfaxSender 발송 → 마감
  for (let i = 0; i < limit; i += 1) {
    let item: EnfaxQueueItem | null
    try {
      item = await opts.gateway.claimNext('claim', opts.cfg.workerName)
    } catch (e) {
      const msg = maskSensitive(e instanceof Error ? e.message : String(e))
      summary.error = msg
      opts.logger.error(`[청구 팩스 대기열] 선점 실패: ${msg}`)
      break
    }
    if (!item) break
    summary.claimed += 1
    const result = await processClaimItem(ctx, item)
    if (result.outcome === 'sent') summary.sent += 1
    else summary.failed += 1
    summary.items.push(result)
  }
  if (summary.claimed === 0 && !summary.error) {
    opts.logger.debug('[청구 팩스 대기열] 대기 중인 보험금 청구 팩스가 없습니다.')
  }
  return summary
}

/** 워커 설정(WorkerConfig)에서 대기열 함수가 쓰는 부분만 추린다. */
export function enfaxClaimQueueCfgFrom(cfg: WorkerConfig): EnfaxClaimQueueCfg {
  return {
    dryRun: cfg.dryRun,
    faxMode: cfg.faxMode,
    enfax: cfg.enfax,
    outDir: cfg.outDir,
    logDir: cfg.logDir,
    workerName: cfg.workerName,
    browserChannel: cfg.browserChannel,
    headless: cfg.headless
  }
}

import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  CHUNK_OVER_PAGES,
  CHUNK_PARALLEL,
  chunkRanges,
  mergePolicyChunks,
  rangeLabel
} from '../../../src/shared/insurance/coverageChunks'
import type { ExtractedDoc } from '../../../src/shared/insurance/coverageExtract'
import { normalizeInsurerName } from '../../../src/shared/insurance/insurerName'
import { analysisSessionFlow, type AnalysisFlow } from './analysisFlow'
import { isOtpTimeoutFailure, isPortalNotOpenedFailure } from './autoRegister'
import type { WorkerConfig } from './config'
import type { CoverageAnalysisStore, CoverageJob } from './coverageAnalysisStore'
import type { InsurerRuntimeConfig } from './insurerConfig'
import { briefScreenError } from './kbClick'
import type { RegistrationFlow } from './kbFlow'
import { runRegistrationSession } from './kbRunner'
import { maskName, maskSensitive, type Logger } from './logger'
import type { WorkerLease } from './workerLease'

/**
 * KB 보장분석 자동 받기.
 *
 *   작업 1건(coverage_analysis_jobs) → KB 로그인·인증번호 → 보장분석 화면 → 화면의 이름이 이 고객인지 확인
 *   → PDF 저장(out 폴더) → 증권별로 읽기(coverage-extract) → 보장분석표의 '저장된 분석'에 넣기
 *
 * 고객등록과 별도의 로그인으로 돈다 — 여기서 실패해도 고객등록 결과는 바뀌지 않는다.
 * KB 에 저장·제출하는 단계는 없다(PDF 를 받으면 끝난다).
 */

/** 화면이 안 열리거나 인증번호가 늦을 때 다시 하는 간격 — 다 쓰면 실패로 알린다. */
export const COVERAGE_RETRY_DELAYS_MS = [2 * 60_000, 10 * 60_000]
/** 이보다 오래 '받는 중'이면 워커가 도중에 꺼진 것으로 보고 다시 한다. */
export const COVERAGE_STALE_MS = 20 * 60_000
const MAX_ATTEMPTS = COVERAGE_RETRY_DELAYS_MS.length + 1
/** 판독 서버가 받는 크기(보장분석표 화면과 같다) */
const MAX_PDF_BYTES = 15 * 1024 * 1024

export type CoverageRunResult = 'idle' | 'done' | 'failed' | 'retry' | 'lease_lost'

export interface CoverageAnalysisDeps {
  cfg: WorkerConfig
  logger: Logger
  lease: Pick<WorkerLease, 'begin' | 'end'>
  store: CoverageAnalysisStore
  /** 로그인에 쓸 보험사 설정과 고객등록 흐름 */
  insurer: InsurerRuntimeConfig
  registrationFlow: RegistrationFlow
  flow: AnalysisFlow
  flowFileName: string
  waitForOtp: (sinceIso: string) => Promise<string | null>
  /** 이미 받은 PDF 를 저장할 파일 이름을 만든다 */
  /** 막힌 화면의 모양(개인정보 없음)을 서버에 남긴다 */
  saveScreenReport?: (report: string) => Promise<void>
  fileNameFor: (customerName: string) => string
  now?: () => Date
  runSession?: typeof runRegistrationSession
  sleep?: (ms: number) => Promise<void>
}

export interface CoverageAnalysis {
  /** 고객등록이 끝난 고객의 작업을 만든다. 실패해도 고객등록에는 영향이 없다. */
  requestAfterRegistration(reg: { id: string; customerId: string }, insurerKey: string): Promise<void>
  /** 지금 할 작업 1건을 처리한다. */
  runOnce(): Promise<CoverageRunResult>
}

/** 지금 할 작업을 고른다 — 다시 할 시각이 안 된 것은 건너뛰고, 오래 멈춘 '받는 중'은 다시 집는다. */
export function pickCoverageJob(jobs: readonly CoverageJob[], insurerKey: string, nowMs: number): CoverageJob | null {
  const want = normalizeInsurerName(insurerKey)
  const since = (iso: string): number => {
    const t = Date.parse(iso)
    return Number.isFinite(t) ? nowMs - t : Infinity
  }
  return (
    jobs.find((j) => {
      if (normalizeInsurerName(j.insurerKey) !== want) return false
      if (j.status === 'running') return since(j.startedAt) >= COVERAGE_STALE_MS
      if (j.status !== 'requested') return false
      return j.attempts === 0 || since(j.updatedAt) >= (COVERAGE_RETRY_DELAYS_MS[j.attempts - 1] ?? 0)
    }) ?? null
  )
}

/** PDF → 증권별 담보. 긴 문서는 몇 쪽씩 나눠 읽고 증권별로 다시 모은다(보장분석표 화면과 같은 규칙). */
export async function readCoveragePdf(
  pdf: Uint8Array,
  extract: CoverageAnalysisStore['extract'],
  fileName = 'kb-analysis.pdf'
): Promise<{ ok: true; docs: ExtractedDoc[] } | { ok: false; error: string }> {
  if (pdf.byteLength > MAX_PDF_BYTES) return { ok: false, error: 'PDF 가 15MB 보다 큽니다.' }
  const { PDFDocument } = await import('pdf-lib')
  let parts: { pdf: Uint8Array; label: string }[] = [{ pdf, label: '' }]
  try {
    const src = await PDFDocument.load(pdf, { ignoreEncryption: true })
    if (src.getPageCount() > CHUNK_OVER_PAGES) {
      if (src.isEncrypted) return { ok: false, error: '암호가 걸린 PDF 라 나눠 읽을 수 없습니다.' }
      parts = []
      for (const pages of chunkRanges(src.getPageCount())) {
        const out = await PDFDocument.create()
        ;(await out.copyPages(src, pages)).forEach((p) => out.addPage(p))
        parts.push({ pdf: await out.save(), label: rangeLabel(pages) })
      }
    }
  } catch {
    // 쪽을 나눌 수 없는 PDF 는 통째로 읽어 본다
    parts = [{ pdf, label: '' }]
  }
  const chunk = parts.length > 1
  const results: ExtractedDoc[][] = new Array(parts.length)
  let failure: string | null = null
  let next = 0
  const lane = async (): Promise<void> => {
    while (!failure && next < parts.length) {
      const i = next
      next += 1
      const input = { fileName, pdf: parts[i].pdf, chunk }
      let r = await extract(input)
      if (!r.ok && r.retry) r = await extract(input)
      // 일부만 읽은 결과는 보장이 빠진 것처럼 보이므로 전체를 실패로 한다
      if (!r.ok) failure = `${parts[i].label ? `${parts[i].label}을 읽지 못했습니다 — ` : ''}${r.error}`
      else results[i] = r.docs
    }
  }
  await Promise.all(Array.from({ length: Math.min(CHUNK_PARALLEL, parts.length) }, () => lane()))
  if (failure) return { ok: false, error: failure }
  const docs = (chunk ? (mergePolicyChunks(results) as ExtractedDoc[]) : results[0]).filter((d) => d.items.length > 0)
  return docs.length > 0 ? { ok: true, docs } : { ok: false, error: 'PDF 에서 담보를 찾지 못했습니다.' }
}

/** 이유 뒤에 다른 문장을 이어 붙일 때 마침표를 하나로 맞춘다 */
const sentence = (s: string): string => `${s.trim().replace(/[.\s]+$/, '')}.`

export function createCoverageAnalysis(deps: CoverageAnalysisDeps): CoverageAnalysis {
  const { cfg, logger, lease, store, insurer, flowFileName } = deps
  const now = deps.now ?? (() => new Date())
  const runSession = deps.runSession ?? runRegistrationSession
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const sessionFlow = analysisSessionFlow(deps.registrationFlow, deps.flow)
  let lastNotice = ''
  /** 같은 안내를 15초마다 되풀이하지 않는다. */
  const notice = (level: 'info' | 'warn', msg: string): void => {
    if (msg !== lastNotice) logger[level](msg)
    lastNotice = msg
  }

  async function finish(job: CoverageJob, patch: Parameters<CoverageAnalysisStore['finish']>[1]): Promise<void> {
    let error = ''
    for (const waitMs of [0, 500, 1500]) {
      if (waitMs) await sleep(waitMs)
      const r = await store.finish(job.id, patch).catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))
      if (r.ok) return
      error = r.error ?? ''
    }
    logger.warn(`[보장분석] 진행 상태를 저장하지 못했습니다: ${maskSensitive(error)}`)
  }

  async function handle(job: CoverageJob): Promise<CoverageRunResult> {
    const customer = job.customer
    const attempt = job.attempts + 1
    const hideName = (s: string): string => (customer?.name ? s.split(customer.name).join('고객') : s)
    const fail = async (reason: string): Promise<CoverageRunResult> => {
      const note = hideName(maskSensitive(reason))
      logger.error(`[보장분석] 실패 — ${note} (작업 ${job.id})`)
      await finish(job, { status: 'failed', note })
      return 'failed'
    }
    if (!customer) return fail('고객 정보를 읽지 못했습니다. 고객이 내 담당인지 확인해 주세요.')
    logger.info(`[보장분석] ${insurer.name} 보장분석 받기 시작 — 고객 ${maskName(customer.name)} · ${attempt}회차 (작업 ${job.id})`)

    let pdfPath = ''
    try {
      const session = await runSession({
        insurer,
        flow: sessionFlow,
        flowFileName,
        config: cfg,
        customer,
        logger,
        otpProvider: deps.waitForOtp
      })
      mkdirSync(cfg.outDir, { recursive: true })
      pdfPath = join(cfg.outDir, deps.fileNameFor(customer.name))
      copyFileSync(session.rawPdfPath, pdfPath)
      rmSync(session.rawPdfPath, { force: true })
    } catch (e) {
      const msg = briefScreenError(e instanceof Error ? e.message : String(e))
      const report = String((e as { screenReport?: unknown } | null)?.screenReport ?? '')
      if (report) await deps.saveScreenReport?.(`[보장분석]\n${report}`).catch(() => undefined)
      const delayMs = COVERAGE_RETRY_DELAYS_MS[attempt - 1]
      if (delayMs !== undefined && (isPortalNotOpenedFailure(e) || isOtpTimeoutFailure(e))) {
        const note = `${sentence(hideName(maskSensitive(msg)))} ${Math.round(delayMs / 60_000)}분 뒤 다시 합니다(${attempt}/${MAX_ATTEMPTS}).`
        logger.warn(`[보장분석] ${note}`)
        await finish(job, { status: 'requested', note })
        return 'retry'
      }
      return fail(msg)
    }

    // 받은 PDF 를 고객 첨부 서류로도 올린다 — 웹 고객 상세에서 원본을 바로 열람(담보 판독 성공 여부와 상관없이)
    if (store.attachPdf) {
      const att = await store
        .attachPdf({ customerId: job.customerId, customerName: customer.name, pdf: readFileSync(pdfPath) })
        .catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }))
      if (att.ok) logger.info('[보장분석] PDF 를 고객 첨부 서류에 올렸습니다 — 웹 고객 상세에서 열람할 수 있습니다.')
      else logger.warn(`[보장분석] PDF 를 고객 첨부에 올리지 못했습니다: ${hideName(maskSensitive(att.error ?? ''))} (PC 의 out 폴더에는 있습니다)`)
    }
    logger.info('[보장분석] PDF 를 저장했습니다. 담보를 읽는 중입니다(길면 몇 분 걸립니다).')
    const saved = 'PDF 는 PC 의 out 폴더에 있으니 보장분석표 화면에 직접 올릴 수 있습니다.'
    try {
      const read = await readCoveragePdf(readFileSync(pdfPath), store.extract)
      if (!read.ok) return await fail(`PDF 는 받았지만 담보를 읽지 못했습니다 — ${sentence(read.error)} ${saved}`)
      const id = `kb-auto-${job.id}`
      const docs = read.docs.map((doc, i) => ({
        ...doc,
        id: `${id}-${i + 1}`,
        fileName: `KB 보장분석 · ${i + 1}. ${[doc.insurer, doc.product].filter(Boolean).join(' ') || '증권'}`,
        kind: 'before' as const
      }))
      const put = await store.saveAnalysis({ id, customerId: job.customerId, customerName: customer.name, docs })
      if (!put.ok) return await fail(`담보는 읽었지만 보장분석표에 저장하지 못했습니다 — ${sentence(put.error ?? '알 수 없는 오류')} ${saved}`)
      await finish(job, { status: 'done', note: null, analysisId: id })
      logger.info(`[보장분석] 완료 — 증권 ${docs.length}건을 보장분석표에 넣었습니다 (작업 ${job.id})`)
      return 'done'
    } catch (e) {
      return fail(`PDF 는 받았지만 처리하지 못했습니다 — ${sentence(e instanceof Error ? e.message : String(e))} ${saved}`)
    }
  }

  return {
    async requestAfterRegistration(reg, insurerKey) {
      if (cfg.dryRun || normalizeInsurerName(insurerKey) !== insurer.key || !reg.customerId) return
      const r = await store
        .request({ customerId: reg.customerId, registrationId: reg.id, insurerKey: insurer.key })
        .catch((e) => ({ ok: false, created: false, error: e instanceof Error ? e.message : String(e) }))
      if (!r.ok) logger.warn(`[보장분석] 작업을 만들지 못했습니다: ${maskSensitive(r.error ?? '')}. 보장분석표 화면의 [KB에서 자동으로 받기]로 할 수 있습니다.`)
      else if (r.created) logger.info('[보장분석] 고객등록이 끝나 KB 보장분석도 이어서 받습니다.')
    },

    async runOnce() {
      let jobs: CoverageJob[] | null
      try {
        jobs = await store.openJobs()
      } catch (e) {
        notice('warn', `[보장분석] 작업을 확인하지 못했습니다: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
        return 'idle'
      }
      if (jobs === null) {
        notice('info', '[보장분석] 서버에 작업표가 아직 없어 쉽니다.')
        return 'idle'
      }
      const job = pickCoverageJob(jobs, insurer.key, now().getTime())
      if (!job) return 'idle'
      if (cfg.dryRun) {
        notice('info', `[DRY_RUN] [보장분석] 받을 작업이 있지만 시험 모드라 하지 않습니다 (작업 ${job.id})`)
        return 'idle'
      }
      if (!(await lease.begin())) return 'lease_lost'
      try {
        // 도중에 꺼지기를 되풀이하는 작업은 끝없이 다시 하지 않는다.
        if (job.attempts >= MAX_ATTEMPTS) {
          await finish(job, { status: 'failed', note: `${MAX_ATTEMPTS}번 시도했지만 끝내지 못했습니다. 다시 받기를 눌러 주세요.` })
          return 'failed'
        }
        if (!(await store.claim(job))) return 'idle'
        return await handle(job)
      } catch (e) {
        notice('warn', `[보장분석] 처리하지 못했습니다: ${maskSensitive(e instanceof Error ? e.message : String(e))}`)
        return 'idle'
      } finally {
        await lease.end()
      }
    }
  }
}

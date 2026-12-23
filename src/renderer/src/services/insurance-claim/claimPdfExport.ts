import {
  buildClaimPdfFilename,
  downloadClaimPdf,
  isMobileNavigator,
  mergeClaimDocuments,
  saveClaimPdf,
  type ClaimPdfInput
} from './claimPdfBundle'
import {
  buildClaimFormValues,
  buildFilledClaimFormPdf,
  findClaimForm,
  type BuildClaimFormItemsOptions,
  type ClaimFormDraft,
  type ClaimFormLike,
  type ClaimFormValuesCustomer,
  type ClaimFormValuesDoc
} from './claimFormFill'
import type { FillItem } from '@renderer/services/files/pdfFill'

/**
 * 보험사별 모바일팩스용 청구서류 PDF 만들기 · 일괄 저장 공용 서비스.
 *
 * - `buildInsurerClaimPdf`: 기존 ClaimFaxPanel(onExportPdf) 로직을 그대로 옮긴 것.
 *   공식 양식 자동 채움(맨 앞장) → 체크한 첨부 서류 → mergeClaimDocuments → 파일명.
 *   전부 이 기기에서 만들며 서버 호출·요금이 없다(주민번호 뒷자리·서명은 넘겨받은 메모리 값만 쓴다).
 * - `saveClaimPdfsBatch`: 보험사별 PDF N개를 한 번에 저장.
 *   · 모바일: navigator.canShare({files:[N]}) → true면 공유 창 1회(파일 앱·모바일팩스).
 *             false/공유 실패(Abort 제외)면 보험사별 순차 saveClaimPdf 폴백.
 *   · PC: downloadClaimPdf 를 300~400ms 간격으로 순차 호출(ZIP 라이브러리 없음).
 *   · 진행률 콜백 + 보험사별 성공/실패 집계. 공유 취소(Abort)는 오류로 세지 않는다.
 */

// ── 보험사 1곳 PDF 만들기 ───────────────────────────────────────────────────────

/** 첨부 서류 최소 인터페이스(File 과 호환 — 테스트에서 가짜 파일을 넣을 수 있게). */
export interface ClaimExportFileLike {
  name: string
  type: string
  arrayBuffer(): Promise<ArrayBuffer>
}

/** 테스트·특수 환경용 의존성 주입(없으면 실제 모듈을 지연 로드한다). */
export interface ClaimPdfExportDeps {
  downloadForm?: (form: ClaimFormLike) => Promise<{ ok: boolean; data?: ArrayBuffer; error?: string }>
  fillPdf?: (original: ArrayBuffer, items: FillItem[]) => Promise<Uint8Array>
}

export interface BuildInsurerClaimPdfInput {
  insurer: string
  /** 고객 레코드(이름·전화·생년월일) — 구조만 맞으면 된다. */
  customer?: ClaimFormValuesCustomer | null
  /** ③ 보험금 청구서 초안(최신 값) — 자동 채움에 쓴다. */
  draft?: ClaimFormDraft | null
  /** 청구비서 판독 서류 요약. */
  docs?: ClaimFormValuesDoc[] | null
  /** 주민등록번호 뒷자리 7자리 — 메모리 전용(저장 금지). */
  rrnBack?: string | null
  /** 등록된 보험사 공식 청구서 양식 목록. */
  forms?: ClaimFormLike[]
  /** 공식 양식 자동 채움 청구서를 맨 앞장에 넣을지(기본 true — 양식이 있을 때만). */
  includeForm?: boolean
  /** 동의 V체크·서명(메모리 전용) — buildFilledClaimFormPdf 옵션. */
  fillOpts?: BuildClaimFormItemsOptions
  /** 업로드 첨부 서류(원본 File). */
  files: ClaimExportFileLike[]
  /** 이 보험사에 넣을 서류 인덱스(중복·범위 밖은 정리). */
  fileIndexes: number[]
  /** 파일명에 넣을 고객 이름(없으면 customer.name). */
  customerName?: string | null
  /** 파일명 날짜(기본 오늘). */
  date?: Date
  deps?: ClaimPdfExportDeps
}

export interface BuildInsurerClaimPdfResult {
  ok: boolean
  insurer: string
  bytes?: Uint8Array
  filename?: string
  /** 자동 채움 청구서가 PDF 맨 앞장에 포함됐는지. */
  formIncluded: boolean
  /** 자동 채움 청구서를 넣지 못한 이유 등 안내(성공 시에도 있을 수 있음). */
  notice?: string
  /** 실패 사유. */
  error?: string
  /** 넣을 서류·청구서가 하나도 없어 건너뜀. */
  empty?: boolean
  /** PDF에 들어간 첨부 서류 수. */
  docCount: number
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback
}

/**
 * 보험사 1곳의 모바일팩스용 PDF를 만든다.
 *  공식 양식 자동 채움 청구서(있으면, 맨 앞장) + 체크한 첨부 서류 → 1개 PDF.
 * 예외를 던지지 않고 `{ ok, error }` 로 돌려준다.
 */
export async function buildInsurerClaimPdf(
  input: BuildInsurerClaimPdfInput
): Promise<BuildInsurerClaimPdfResult> {
  const insurer = String(input.insurer ?? '').trim()
  const files = input.files ?? []
  const forms = input.forms ?? []
  const idxs = [...new Set(input.fileIndexes ?? [])]
    .filter((i) => Number.isInteger(i) && i >= 0 && i < files.length)
    .sort((a, b) => a - b)

  const form = insurer ? findClaimForm(forms, insurer) : undefined
  const includeForm = Boolean(form) && (input.includeForm ?? true)
  const customer = input.customer ?? null
  const values = buildClaimFormValues({
    customer,
    draft: input.draft ?? null,
    insurer,
    docs: input.docs ?? null,
    rrnBack: input.rrnBack ?? null
  })
  const hasFormValues = Boolean(values.insuredName?.trim())
  const wantForm = includeForm && hasFormValues
  if (idxs.length === 0 && !wantForm) {
    return {
      ok: false,
      insurer,
      formIncluded: false,
      docCount: 0,
      empty: true,
      error: 'PDF로 저장할 서류가 없습니다.'
    }
  }

  const docs: ClaimPdfInput[] = []
  let formIncluded = false
  let notice = ''
  try {
    // 공식 양식이 등록된 보험사면 자동 채움 청구서 PDF를 맨 앞장(1쪽~)으로 넣는다.
    if (includeForm && form) {
      if (!hasFormValues) {
        notice = '고객 이름이 없어 자동 채움 청구서는 넣지 않았습니다.'
      } else {
        try {
          const fill =
            input.deps?.fillPdf ??
            (await import('@renderer/services/files/pdfFill')).fillPdf
          const download =
            input.deps?.downloadForm ??
            (await import('./claimFormLibrary')).downloadClaimForm
          const built = await buildFilledClaimFormPdf(form, values, { download, fill }, input.fillOpts ?? {})
          if (built.ok && built.bytes) {
            docs.push({
              name: `${form.insurer}_청구서_자동채움.pdf`,
              type: 'application/pdf',
              bytes: built.bytes
            })
            formIncluded = true
          } else {
            notice = `${built.error ?? '자동 채움 청구서를 만들지 못했습니다.'} 첨부 서류만 저장했습니다.`
          }
        } catch {
          notice = '자동 채움 청구서를 만들지 못해 첨부 서류만 저장했습니다.'
        }
      }
    }
    const pickedDocs = await Promise.all(
      idxs.map(async (i) => {
        const f = files[i]
        return { name: f.name, type: f.type, bytes: new Uint8Array(await f.arrayBuffer()) }
      })
    )
    docs.push(...pickedDocs)
    if (docs.length === 0) throw new Error(notice || 'PDF로 저장할 서류가 없습니다.')
    const bytes = await mergeClaimDocuments(docs)
    const filename = buildClaimPdfFilename({
      customerName: input.customerName ?? customer?.name ?? null,
      insurer,
      date: input.date ?? new Date()
    })
    return {
      ok: true,
      insurer,
      bytes,
      filename,
      formIncluded,
      notice: notice || undefined,
      docCount: idxs.length
    }
  } catch (e) {
    return {
      ok: false,
      insurer,
      formIncluded,
      notice: notice || undefined,
      docCount: idxs.length,
      error: errorMessage(e, 'PDF를 만들지 못했습니다.')
    }
  }
}

// ── 보험사별 PDF 일괄 저장 ──────────────────────────────────────────────────────

export interface SaveClaimPdfItem {
  insurer: string
  bytes: Uint8Array
  filename: string
}

export interface ClaimPdfBatchProgress {
  /** 1부터 시작하는 순번. */
  index: number
  total: number
  insurer: string
  /** 화면에 그대로 보여 줄 진행 문구. */
  message: string
}

export type ClaimPdfBatchItemStatus = 'shared' | 'saved' | 'cancelled' | 'failed'

export interface ClaimPdfBatchItemResult {
  insurer: string
  filename: string
  /** shared·saved 만 true (취소·실패는 false). */
  ok: boolean
  status: ClaimPdfBatchItemStatus
  error?: string
}

export type ClaimPdfBatchMode = 'share' | 'sequential' | 'cancelled' | 'failed' | 'empty'

export interface ClaimPdfBatchResult {
  ok: boolean
  mode: ClaimPdfBatchMode
  items: ClaimPdfBatchItemResult[]
  successCount: number
  failedCount: number
  cancelledCount: number
}

export interface SaveClaimPdfsBatchOptions {
  /** PC 순차 다운로드 간격(ms). 기본 350ms (브라우저 연속 다운로드 차단 완화). */
  downloadIntervalMs?: number
}

/** 일괄 저장 기본 간격 — 300~400ms 사이. */
export const CLAIM_PDF_DOWNLOAD_INTERVAL_MS = 350

/** 진행 문구 — "삼성화재 PDF 만드는 중 (1/3)" / "삼성화재 PDF 저장 중 (1/3)". */
export function claimPdfBatchProgressMessage(
  insurer: string,
  index: number,
  total: number,
  phase: 'build' | 'save' = 'save'
): string {
  return phase === 'build'
    ? `${insurer} PDF 만드는 중 (${index}/${total})`
    : `${insurer} PDF 저장 중 (${index}/${total})`
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isAbortError(err: unknown): boolean {
  return Boolean(err) && (err as { name?: string }).name === 'AbortError'
}

function summarizeResults(
  items: ClaimPdfBatchItemResult[],
  mode: ClaimPdfBatchMode
): ClaimPdfBatchResult {
  const successCount = items.filter((i) => i.ok).length
  const failedCount = items.filter((i) => i.status === 'failed').length
  const cancelledCount = items.filter((i) => i.status === 'cancelled').length
  return { ok: failedCount === 0 && successCount > 0, mode, items, successCount, failedCount, cancelledCount }
}

/**
 * 보험사별로 미리 만든 PDF N개를 한 번에 저장한다.
 *  - 모바일: 다중 파일 공유창 1회(navigator.canShare({files}) → navigator.share).
 *            다중 공유가 안 되거나(Abort 제외) 실패하면 보험사별 순차 saveClaimPdf 로 폴백.
 *  - PC: downloadClaimPdf 순차 호출(간격 downloadIntervalMs, 기본 350ms).
 */
export async function saveClaimPdfsBatch(
  items: SaveClaimPdfItem[],
  onProgress?: (progress: ClaimPdfBatchProgress) => void,
  opts: SaveClaimPdfsBatchOptions = {}
): Promise<ClaimPdfBatchResult> {
  const list = (items ?? []).filter((it) => it && it.bytes && it.filename)
  const total = list.length
  if (total === 0) {
    return { ok: false, mode: 'empty', items: [], successCount: 0, failedCount: 0, cancelledCount: 0 }
  }

  const results: ClaimPdfBatchItemResult[] = []

  // ── 모바일: 다중 파일 공유 1회 ──────────────────────────────────────────────
  if (isMobileNavigator()) {
    const nav =
      typeof navigator !== 'undefined'
        ? (navigator as Navigator & { canShare?: (data: ShareData) => boolean })
        : null
    let files: File[] | null = null
    let multiShareable = false
    if (
      nav &&
      typeof nav.share === 'function' &&
      typeof nav.canShare === 'function' &&
      typeof File !== 'undefined'
    ) {
      try {
        files = list.map((it) => new File([it.bytes as BlobPart], it.filename, { type: 'application/pdf' }))
        multiShareable = nav.canShare({ files })
      } catch {
        multiShareable = false
      }
    }
    if (multiShareable && files && nav) {
      onProgress?.({
        index: 1,
        total,
        insurer: list[0].insurer,
        message: `보험사별 PDF ${total}개 공유 창 여는 중`
      })
      try {
        await nav.share({ files, title: `청구서류_${total}개사` })
        return {
          ok: true,
          mode: 'share',
          items: list.map((it) => ({
            insurer: it.insurer,
            filename: it.filename,
            ok: true,
            status: 'shared'
          })),
          successCount: total,
          failedCount: 0,
          cancelledCount: 0
        }
      } catch (err) {
        if (isAbortError(err)) {
          // 사용자가 공유 창을 닫음 — 오류 아님
          return {
            ok: false,
            mode: 'cancelled',
            items: list.map((it) => ({
              insurer: it.insurer,
              filename: it.filename,
              ok: false,
              status: 'cancelled'
            })),
            successCount: 0,
            failedCount: 0,
            cancelledCount: total
          }
        }
        // 다중 공유 실패(권한·미지원 등) → 보험사별 순차 저장으로 폴백
      }
    }

    // 모바일 폴백: 보험사별 순차 saveClaimPdf (파일별 공유 또는 다운로드)
    for (let i = 0; i < total; i += 1) {
      const it = list[i]
      onProgress?.({
        index: i + 1,
        total,
        insurer: it.insurer,
        message: claimPdfBatchProgressMessage(it.insurer, i + 1, total, 'save')
      })
      try {
        const res = await saveClaimPdf(it.bytes, it.filename)
        if (res.mode === 'cancelled') {
          results.push({ insurer: it.insurer, filename: it.filename, ok: false, status: 'cancelled' })
        } else if (res.mode === 'share') {
          results.push({ insurer: it.insurer, filename: it.filename, ok: true, status: 'shared' })
        } else {
          results.push({ insurer: it.insurer, filename: it.filename, ok: true, status: 'saved' })
        }
      } catch (e) {
        results.push({
          insurer: it.insurer,
          filename: it.filename,
          ok: false,
          status: 'failed',
          error: errorMessage(e, 'PDF를 저장하지 못했습니다.')
        })
      }
    }
    return summarizeResults(results, 'sequential')
  }

  // ── PC: 순차 다운로드 (300~400ms 간격) ─────────────────────────────────────
  const interval = Math.max(0, opts.downloadIntervalMs ?? CLAIM_PDF_DOWNLOAD_INTERVAL_MS)
  for (let i = 0; i < total; i += 1) {
    const it = list[i]
    onProgress?.({
      index: i + 1,
      total,
      insurer: it.insurer,
      message: claimPdfBatchProgressMessage(it.insurer, i + 1, total, 'save')
    })
    try {
      downloadClaimPdf(it.bytes, it.filename)
      results.push({ insurer: it.insurer, filename: it.filename, ok: true, status: 'saved' })
    } catch (e) {
      results.push({
        insurer: it.insurer,
        filename: it.filename,
        ok: false,
        status: 'failed',
        error: errorMessage(e, 'PDF를 저장하지 못했습니다.')
      })
    }
    if (i < total - 1 && interval > 0) await sleep(interval)
  }
  return summarizeResults(results, 'sequential')
}

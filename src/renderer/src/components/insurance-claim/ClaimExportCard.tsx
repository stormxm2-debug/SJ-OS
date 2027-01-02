import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowLeft, Check, Copy, FileDown, FileSignature, Loader2 } from 'lucide-react'
import { copyText } from '@renderer/services/share/clipboard'
import { downloadClaimForm, type InsurerClaimForm } from '@renderer/services/insurance-claim/claimFormLibrary'
import { buildClaimFormValues, buildFilledClaimFormPdf, findClaimForm } from '@renderer/services/insurance-claim/claimFormFill'
import { buildInsurerFaxMap, findInsurerFax, noFixedFaxNote, suggestRouting, type InsurerFax } from '@renderer/services/insurance-claim/claimFaxService'
import {
  buildClaimPdfFilename,
  downloadClaimPdf,
  mergeClaimDocuments,
  saveClaimPdf,
  type ClaimPdfInput
} from '@renderer/services/insurance-claim/claimPdfBundle'
import {
  buildInsurerClaimPdf,
  claimPdfBatchProgressMessage,
  saveClaimPdfsBatch,
  type ClaimPdfBatchItemResult,
  type ClaimPdfBatchResult,
  type SaveClaimPdfItem
} from '@renderer/services/insurance-claim/claimPdfExport'
import {
  buildClaimRecommendationsFromCompanies,
  matchingInsurerNames,
  recommendedInsurerNames
} from '@renderer/services/insurance-claim/claimCoverageRecommendation'
import type { ClaimExpertResult } from '@renderer/services/insurance-claim/claimExpertService'
import {
  claimDraftFromWorkspace,
  getClaimWorkspaceState,
  selectFaxableClaimFiles,
  setClaimConsentChecked,
  setClaimSelectedInsurers,
  setClaimSignatureDataUrl,
  useClaimWorkspace
} from '@renderer/services/insurance-claim/claimWorkspaceStore'
import {
  ENFAX_FAX_UNVERIFIED_NOTE,
  ENFAX_QUEUE_POLL_MS,
  cancelEnfaxQueueRequest,
  enqueueEnfaxClaim,
  enfaxStatusDisplay,
  fetchEnfaxQueueStatus,
  isEnfaxStatusPending,
  isVerifiedEnfaxFax,
  type EnfaxQueueStatus
} from '@renderer/services/insurance-claim/enfaxFaxQueueService'
import { buildInsurerPickerGroups, type InsurerPickerItem } from '@shared/insurance/insurerCategory'
import { normalizeInsurerName } from '@shared/insurance/insurerName'
import { ClaimStepHeading } from './ClaimStepBar'
import ClaimRecommendationCard from './ClaimRecommendationCard'
import SignaturePad from './SignaturePad'

/**
 * Step 4 — 동의 체크 · 서명 · 최종 PDF 통합 카드.
 *
 * 위→아래 순서로 한 카드 안에:
 *  1) 동의서 일괄 V체크 토글 (기본 ON)
 *  2) 서명 패드 (SignaturePad) — 공용 메모리 저장소와 연결, 한 번 쓰면 모든 서명란에 자동 반영
 *  3) 보험사별 원클릭 액션 리스트 — [로고] 보험사 · 공식 양식 · FAX 번호 [번호 복사]
 *     첨부 서류 N개 + 자동 채움 청구서 1장 → [모바일팩스용 PDF 저장] + [양식 위치 직접 보기/편집]
 *  4) 관리자: 공식 양식 PDF 등록 <details> (부모가 adminSection 으로 넘김)
 *
 * PDF는 전부 이 기기에서 만들고 서버로 보내지 않는다(무료). 주민번호 뒷자리·서명 이미지는
 * 공용 저장소(메모리 전용)에서만 읽는다 — localStorage·DB에 저장하지 않는다.
 */
export interface ClaimExportCardProps {
  forms: InsurerClaimForm[]
  faxList: InsurerFax[]
  canManageForms: boolean
  formBusy: boolean
  formNote?: string
  /** [양식 위치 직접 보기/편집] — 부모가 PdfFillEditor 로 연다 */
  onOpenForm: (form: InsurerClaimForm) => void
  onPrev?: () => void
  onGoToStep1?: () => void
  /** 하단에 붙일 관리자 양식 등록 <details> 등 */
  adminSection?: ReactNode
}

/** 4단계 안의 작은 소제목 — 번호 동그라미 + 제목 (+ 보조 설명). */
function StepMini({ n, title, sub }: { n: number; title: string; sub?: string }): JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#e8f3ff] text-[12px] font-black text-[#2272eb]">{n}</span>
      <span className="min-w-0">
        <span className="text-[14.5px] font-extrabold text-[#0e1e3a]">{title}</span>
        {sub ? <span className="block text-[12.5px] font-semibold leading-4 text-[#64748b] sm:ml-1.5 sm:inline">{sub}</span> : null}
      </span>
    </div>
  )
}

function monogram(name: string): string {
  const s = name.replace(/[^가-힣A-Za-z0-9]/g, '')
  return (s.slice(0, 2) || '?').toUpperCase()
}

/** [📠 엔팩스로 보내기] 확인 모달 1회 — 수신 보험사·팩스번호·파일명을 보여 주고 요청한다. */
interface EnfaxConfirmState {
  insurer: string
  fax: string
  filename: string
  bytes: Uint8Array
  customerName: string
  docsCount: number
  formIncluded: boolean
  /** 자동 채움 청구서를 넣지 못한 이유(보안 PDF 양식 등) — 보내기 전에 보여 준다. */
  notice: string
}

/** 화면에 보이는 발송 요청 상태 배지(대기 중 → PC 발송 중 → 발송 완료 / 발송 실패). */
interface EnfaxRequestState {
  id: string
  status: EnfaxQueueStatus
  resultNote?: string
  sentAt?: string
}

function enfaxBadgeCls(tone: ReturnType<typeof enfaxStatusDisplay>['tone']): string {
  switch (tone) {
    case 'ok':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700'
    case 'fail':
      return 'border-rose-200 bg-rose-50 text-rose-700'
    case 'busy':
      return 'border-[#b3d4ff] bg-[#e8f3ff] text-[#1957c2]'
    case 'muted':
      return 'border-[#e2e8f0] bg-[#f8fafc] text-[#64748b]'
    default:
      return 'border-amber-200 bg-amber-50 text-amber-800'
  }
}

export default function ClaimExportCard({
  forms,
  faxList,
  canManageForms,
  formBusy,
  formNote,
  onOpenForm,
  onPrev,
  onGoToStep1,
  adminSection
}: ClaimExportCardProps): JSX.Element {
  const ws = useClaimWorkspace()
  const b = ws.basicInfo
  const insuredName = b.insuredName.trim()

  const [exporting, setExporting] = useState<string | null>(null)
  const [exportStates, setExportStates] = useState<Record<string, { ok: boolean; text: string }>>({})
  const [copyStates, setCopyStates] = useState<Record<string, 'ok' | 'fail'>>({})
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchNote, setBatchNote] = useState<string | undefined>()
  // 엔팩스 대기열 발송 — 보험사별 요청 상태 · 오류 · 확인 모달
  const [enfaxBusy, setEnfaxBusy] = useState<string | null>(null)
  const [enfaxConfirm, setEnfaxConfirm] = useState<EnfaxConfirmState | null>(null)
  const [enfaxRequests, setEnfaxRequests] = useState<Record<string, EnfaxRequestState>>({})
  const [enfaxErrors, setEnfaxErrors] = useState<Record<string, string>>({})

  // 이번에 뽑을 보험사: 여러 개 체크했으면 그 목록, 아니면 입력한 한 곳 (중복 제거)
  const targets = useMemo(() => {
    const list = ws.selectedInsurers.length > 0 ? ws.selectedInsurers : ws.insurer.trim() ? [ws.insurer.trim()] : []
    const seen = new Set<string>()
    return list.filter((n) => {
      const key = normalizeInsurerName(n) || n.trim()
      if (!key || seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [ws.selectedInsurers, ws.insurer])

  const faxMap = useMemo(() => buildInsurerFaxMap(faxList), [faxList])
  const findFax = (name: string): InsurerFax | undefined => {
    const exact = findInsurerFax(faxMap, name)
    if (exact) return exact
    const key = normalizeInsurerName(name) || name.replace(/\s/g, '')
    if (!key) return undefined
    return faxList.find((f) => {
      const fk = normalizeInsurerName(f.insurer) || f.insurer.replace(/\s/g, '')
      return fk.length > 0 && (fk.includes(key) || key.includes(fk))
    })
  }

  // 보험사 로고 — 번들 로고 우선, 없으면 브랜드색 모노그램
  const markByKey = useMemo(() => {
    const map = new Map<string, InsurerPickerItem>()
    for (const g of buildInsurerPickerGroups({ forms: forms.map((f) => f.insurer), faxes: faxList.map((f) => f.insurer) })) {
      for (const it of g.items) {
        const k = normalizeInsurerName(it.name)
        if (k && !map.has(k)) map.set(k, it)
      }
    }
    return map
  }, [forms, faxList])
  const [failedLogos, setFailedLogos] = useState<Record<string, boolean>>({})

  const faxableFiles = useMemo(() => selectFaxableClaimFiles(ws.attachedFiles, ws.analysisDocs), [ws.attachedFiles, ws.analysisDocs])
  const hasFiles = faxableFiles.length > 0
  const excludedCount = ws.attachedFiles.length - faxableFiles.length

  const findForm = (name: string): InsurerClaimForm | undefined => findClaimForm(forms, name)
  const officialTargets = useMemo(() => targets.filter((n) => findForm(n)), [targets, forms])

  const buildValues = (insurer: string): Record<string, string> =>
    buildClaimFormValues({
      customer: { name: b.insuredName, phone: b.insuredPhone, birthDate: b.insuredBirth },
      draft: claimDraftFromWorkspace(ws),
      insurer,
      docs: ws.analysisDocs,
      rrnBack: ws.rrnBack,
      claimDate: b.claimDate
    })

  const fillOpts = { consentChecks: ws.consentChecked, signatureDataUrl: ws.signatureDataUrl }

  // ── 담보별 추천 카드(PR #496) · 보험사별 PDF 일괄 저장 · 청구 완료 체크리스트 ──
  // 청구비서 분석의 회사별·담보별 예상 금액(analysisCompanies)을 공용 저장소에서 읽어
  // 같은 추천 카드를 Step 4 에서 그대로 다시 그린다.
  const recommendations = useMemo(() => buildClaimRecommendationsFromCompanies(ws.analysisCompanies), [ws.analysisCompanies])
  const recommendedNames = useMemo(() => recommendedInsurerNames(recommendations), [recommendations])
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkProgress, setBulkProgress] = useState<{ index: number; total: number; message: string } | null>(null)
  const [bulkResult, setBulkResult] = useState<ClaimPdfBatchResult | null>(null)
  const [claimDone, setClaimDone] = useState<Record<string, boolean>>({})

  useEffect(() => {
    setBulkResult(null)
    setBulkProgress(null)
    setClaimDone({})
  }, [ws.analysisCompanies])

  const normKey = (n: string): string => normalizeInsurerName(n) || n.replace(/\s+/g, '')
  const companyPool = useMemo(() => {
    const seen = new Set<string>()
    const out: string[] = []
    for (const n of [...ws.analysisCompanies.map((c) => c.name), ...targets]) {
      const name = String(n ?? '').trim()
      if (!name) continue
      const key = normKey(name)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(name)
    }
    return out
  }, [ws.analysisCompanies, targets])

  const updateSelected = (next: string[]): void => {
    const dedup: string[] = []
    const seen = new Set<string>()
    for (const n of next) {
      const name = String(n ?? '').trim()
      if (!name) continue
      const key = normKey(name)
      if (seen.has(key)) continue
      seen.add(key)
      dedup.push(name)
    }
    const cur = ws.insurer.trim()
    const keep = cur && dedup.some((n) => normKey(n) === normKey(cur)) ? cur : dedup[dedup.length - 1] ?? ''
    setClaimSelectedInsurers(dedup, keep)
  }
  const isRecInsurerSelected = (recInsurer: string): boolean => {
    const names = matchingInsurerNames(recInsurer, companyPool)
    if (names.length === 0) return false
    return names.some((n) => targets.some((t) => normKey(t) === normKey(n)))
  }
  const toggleRecInsurer = (recInsurer: string): void => {
    const names = matchingInsurerNames(recInsurer, companyPool)
    if (names.length === 0) return
    const anyOn = names.some((n) => targets.some((t) => normKey(t) === normKey(n)))
    if (anyOn) updateSelected(targets.filter((t) => !names.some((n) => normKey(n) === normKey(t))))
    else updateSelected([...targets, ...names])
  }
  const toggleAllRec = (select: boolean): void => {
    const matched: string[] = []
    for (const rn of recommendedNames) matched.push(...matchingInsurerNames(rn, companyPool))
    if (select) updateSelected([...targets, ...matched])
    else updateSelected(targets.filter((t) => !matched.some((n) => normKey(n) === normKey(t))))
  }

  const canExportFor = (name: string): boolean => hasFiles || (Boolean(findForm(name)) && Boolean(insuredName))
  const exportReadyTargets = useMemo(
    // eslint-disable-next-line react-hooks/exhaustive-deps
    () => targets.filter((n) => canExportFor(n)),
    [targets, hasFiles, insuredName, forms]
  )

  const onCopyFax = (insurer: string, fax: string): void => {
    void copyText(fax).then((ok) => {
      setCopyStates((prev) => ({ ...prev, [insurer]: ok ? 'ok' : 'fail' }))
      if (!ok) return
      window.setTimeout(() => {
        setCopyStates((prev) => {
          if (prev[insurer] !== 'ok') return prev
          const next = { ...prev }
          delete next[insurer]
          return next
        })
      }, 2000)
    })
  }

  /** 보험사 1곳 — 자동 채움 청구서(맨 앞장) + 첨부 서류를 1개의 PDF로 병합한다(저장·엔팩스 공용). */
  const buildMergedClaimPdf = async (
    insurer: string,
    form: InsurerClaimForm | undefined
  ): Promise<{ bytes: Uint8Array; filename: string; formIncluded: boolean; notice: string }> => {
    const wantForm = Boolean(form) && Boolean(insuredName)
    if (faxableFiles.length === 0 && !wantForm) throw new Error('PDF로 저장할 서류가 없습니다.')
    const docs: ClaimPdfInput[] = []
    let formIncluded = false
    let notice = ''
    if (form && insuredName) {
      const values = buildValues(insurer)
      try {
        const { fillPdf } = await import('@renderer/services/files/pdfFill')
        const built = await buildFilledClaimFormPdf(form, values, { download: downloadClaimForm, fill: fillPdf }, fillOpts)
        if (built.ok && built.bytes) {
          docs.push({ name: `${form.insurer}_청구서_자동채움.pdf`, type: 'application/pdf', bytes: built.bytes })
          formIncluded = true
        } else {
          notice = `${built.error ?? '자동 채움 청구서를 만들지 못했습니다.'} 첨부 서류만 넣었습니다.`
        }
      } catch {
        notice = '자동 채움 청구서를 만들지 못해 첨부 서류만 넣었습니다.'
      }
    } else if (form && !insuredName) {
      notice = '성명이 비어 있어 자동 채움 청구서는 넣지 않았습니다.'
    }
    const pickedDocs = await Promise.all(
      faxableFiles.map(async (f) => ({
        name: f.name,
        type: f.type,
        bytes: new Uint8Array(await f.arrayBuffer())
      }))
    )
    docs.push(...pickedDocs)
    if (docs.length === 0) throw new Error(notice || 'PDF로 저장할 서류가 없습니다.')
    const bytes = await mergeClaimDocuments(docs)
    const filename = buildClaimPdfFilename({ customerName: insuredName || null, insurer, date: new Date() })
    return { bytes, filename, formIncluded, notice }
  }

  /** ① [모바일팩스용 PDF 저장] — 보험사 1곳의 병합 PDF를 저장(PC)·공유(모바일). 무료·기존 동작 그대로. */
  const onExportPdf = async (insurer: string, form: InsurerClaimForm | undefined): Promise<void> => {
    if (exporting) return
    const wantForm = Boolean(form) && Boolean(insuredName)
    if (faxableFiles.length === 0 && !wantForm) return
    setExporting(insurer)
    setExportStates((prev) => {
      if (!(insurer in prev)) return prev
      const next = { ...prev }
      delete next[insurer]
      return next
    })
    try {
      const { bytes, filename, formIncluded, notice } = await buildMergedClaimPdf(insurer, form)
      const res = await saveClaimPdf(bytes, filename)
      if (res.mode === 'cancelled') return // 공유 취소는 조용히 무시
      const sizeMb = (bytes.byteLength / 1024 / 1024).toFixed(1)
      const text =
        (res.mode === 'share'
          ? `공유 창으로 넘겼습니다 · ${filename} (${sizeMb}MB)`
          : `PDF로 저장했습니다 · ${filename} (${sizeMb}MB)`) +
        (formIncluded ? ' · 자동 채움 청구서 포함' : '') +
        (notice ? ` · ${notice}` : '')
      setExportStates((prev) => ({ ...prev, [insurer]: { ok: true, text } }))
    } catch (e) {
      setExportStates((prev) => ({
        ...prev,
        [insurer]: { ok: false, text: e instanceof Error ? e.message : 'PDF를 만들지 못했습니다.' }
      }))
    } finally {
      setExporting(null)
    }
  }

  /**
   * ② [📠 엔팩스로 보내기] 1단계 — 병합 PDF 를 만들고 확인 모달을 띄운다.
   *  · 공식 검증 팩스번호가 없는 보험사는 호출되지 않는다(버튼 비활성).
   *  · 요청은 모달에서 [엔팩스로 보내기]를 한 번 더 눌러야 대기열에 들어간다.
   */
  const onPrepareEnfax = async (insurer: string, form: InsurerClaimForm | undefined, fx: InsurerFax | undefined): Promise<void> => {
    if (exporting || enfaxBusy !== null) return
    if (!fx || !isVerifiedEnfaxFax(fx.fax)) return
    if (!canExportFor(insurer)) return
    setEnfaxBusy(insurer)
    setEnfaxErrors((prev) => {
      if (!(insurer in prev)) return prev
      const next = { ...prev }
      delete next[insurer]
      return next
    })
    try {
      const built = await buildMergedClaimPdf(insurer, form)
      setEnfaxConfirm({
        insurer,
        fax: fx.fax,
        filename: built.filename,
        bytes: built.bytes,
        customerName: insuredName,
        docsCount: faxableFiles.length,
        formIncluded: built.formIncluded,
        notice: built.notice
      })
    } catch (e) {
      setEnfaxErrors((prev) => ({
        ...prev,
        [insurer]: e instanceof Error ? e.message : '청구서 PDF를 만들지 못했습니다.'
      }))
    } finally {
      setEnfaxBusy(null)
    }
  }

  /** ② 확인 모달 승인 — 병합 PDF 를 비공개 Storage 에 올리고 enfax_fax_queue(kind='claim') 에 pending 등록. */
  const onConfirmEnfax = async (): Promise<void> => {
    const pending = enfaxConfirm
    if (!pending || enfaxBusy !== null) return
    setEnfaxBusy(pending.insurer)
    setEnfaxErrors((prev) => {
      if (!(pending.insurer in prev)) return prev
      const next = { ...prev }
      delete next[pending.insurer]
      return next
    })
    try {
      const res = await enqueueEnfaxClaim({
        insurerName: pending.insurer,
        faxNumber: pending.fax,
        customerName: pending.customerName || null,
        fileName: pending.filename,
        bytes: pending.bytes
      })
      setEnfaxConfirm(null)
      if (!res.ok || !res.id) {
        setEnfaxErrors((prev) => ({ ...prev, [pending.insurer]: res.error ?? '엔팩스 발송 요청을 저장하지 못했습니다.' }))
        return
      }
      setEnfaxRequests((prev) => ({
        ...prev,
        [pending.insurer]: { id: res.id!, status: res.status ?? 'pending' }
      }))
    } finally {
      setEnfaxBusy(null)
    }
  }

  /** 대기 중인 요청 취소(아직 워커가 가져가지 않았을 때만). */
  const onCancelEnfax = async (insurer: string): Promise<void> => {
    const req = enfaxRequests[insurer]
    if (!req || enfaxBusy !== null) return
    setEnfaxBusy(insurer)
    try {
      const res = await cancelEnfaxQueueRequest(req.id)
      if (!res.ok) {
        setEnfaxErrors((prev) => ({ ...prev, [insurer]: res.error ?? '요청을 취소하지 못했습니다.' }))
        return
      }
      setEnfaxRequests((prev) =>
        prev[insurer] ? { ...prev, [insurer]: { ...prev[insurer], status: 'canceled' } } : prev
      )
    } finally {
      setEnfaxBusy(null)
    }
  }

  // 대기 중·PC 발송 중인 요청만 주기적으로 다시 읽어 상태 배지를 바꾼다(폴링).
  const enfaxPendingKey = useMemo(
    () =>
      Object.values(enfaxRequests)
        .filter((r) => isEnfaxStatusPending(r.status))
        .map((r) => r.id)
        .sort()
        .join(','),
    [enfaxRequests]
  )
  useEffect(() => {
    if (!enfaxPendingKey) return
    let cancelled = false
    const tick = async (): Promise<void> => {
      const ids = enfaxPendingKey.split(',').filter(Boolean)
      const rows = await fetchEnfaxQueueStatus(ids)
      if (cancelled) return
      setEnfaxRequests((prev) => {
        let changed = false
        const next = { ...prev }
        for (const [insurer, req] of Object.entries(prev)) {
          const row = rows[req.id]
          if (!row) continue
          if (row.status !== req.status || row.resultNote !== req.resultNote || row.sentAt !== req.sentAt) {
            next[insurer] = { ...req, status: row.status, resultNote: row.resultNote, sentAt: row.sentAt }
            changed = true
          }
        }
        return changed ? next : prev
      })
    }
    void tick()
    const timer = window.setInterval(() => void tick(), ENFAX_QUEUE_POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [enfaxPendingKey])

  /**
   * [보험사별 PDF N개 한 번에 저장] — 선택된 보험사를 순서대로 하나씩 만들고(메모리 보호),
   * 모바일은 다중 파일 공유창 1회 / PC는 순차 다운로드로 넘긴다(PR #496 그대로 — Step 4 로 이전).
   */
  const onSaveAllPdfs = async (): Promise<void> => {
    if (bulkBusy) return
    const list = [...exportReadyTargets]
    if (list.length === 0) return
    const total = list.length
    setBulkBusy(true)
    setBulkResult(null)
    setBulkProgress({ index: 1, total, message: claimPdfBatchProgressMessage(list[0], 1, total, 'build') })
    const pseudoResult = { companies: ws.analysisCompanies, docs: ws.analysisDocs } as unknown as ClaimExpertResult
    const plan = suggestRouting(pseudoResult, ws.attachedFiles.map((f) => f.name))
    const built: SaveClaimPdfItem[] = []
    const builtInfo: Record<string, { size: number; formIncluded: boolean; notice?: string }> = {}
    const failedBuilds = new Map<string, ClaimPdfBatchItemResult>()
    try {
      for (let i = 0; i < total; i += 1) {
        const insurer = list[i]
        setBulkProgress({ index: i + 1, total, message: claimPdfBatchProgressMessage(insurer, i + 1, total, 'build') })
        const matchedPlan = plan.perCompany.find(
          (pc) => matchingInsurerNames(pc.insurer, [insurer]).length > 0 || normKey(pc.insurer) === normKey(insurer)
        )
        const idxs = matchedPlan ? matchedPlan.fileIndexes : plan.faxableIndexes
        const includeForm = Boolean(findForm(insurer)) && Boolean(insuredName)
        const out = await buildInsurerClaimPdf({
          insurer,
          customer: { name: b.insuredName, phone: b.insuredPhone, birthDate: b.insuredBirth },
          draft: claimDraftFromWorkspace(getClaimWorkspaceState()),
          docs: ws.analysisDocs,
          rrnBack: ws.rrnBack,
          forms,
          includeForm,
          fillOpts,
          files: ws.attachedFiles,
          fileIndexes: idxs,
          customerName: insuredName || null
        })
        if (out.ok && out.bytes && out.filename) {
          built.push({ insurer, bytes: out.bytes, filename: out.filename })
          builtInfo[insurer] = { size: out.bytes.byteLength, formIncluded: out.formIncluded, notice: out.notice }
        } else {
          failedBuilds.set(insurer, {
            insurer,
            filename: '',
            ok: false,
            status: 'failed',
            error: out.error ?? 'PDF를 만들지 못했습니다.'
          })
        }
      }

      const saveRes: ClaimPdfBatchResult | null =
        built.length > 0
          ? await saveClaimPdfsBatch(built, (p) => setBulkProgress({ index: p.index, total: p.total, message: p.message }))
          : null

      const savedByInsurer = new Map((saveRes?.items ?? []).map((it) => [it.insurer, it]))
      const items: ClaimPdfBatchItemResult[] = list.map((insurer) => {
        const saved = savedByInsurer.get(insurer)
        if (saved) return saved
        return (
          failedBuilds.get(insurer) ?? {
            insurer,
            filename: '',
            ok: false,
            status: 'failed',
            error: 'PDF를 저장하지 못했습니다.'
          }
        )
      })
      const successCount = items.filter((it) => it.ok).length
      const failedCount = items.filter((it) => it.status === 'failed').length
      const cancelledCount = items.filter((it) => it.status === 'cancelled').length
      setBulkResult({ ok: failedCount === 0 && successCount > 0, mode: saveRes?.mode ?? 'failed', items, successCount, failedCount, cancelledCount })

      setExportStates((prev) => {
        const next = { ...prev }
        for (const it of items) {
          if (it.status === 'cancelled') continue
          if (it.ok) {
            const info = builtInfo[it.insurer]
            const sizeMb = ((info?.size ?? 0) / 1024 / 1024).toFixed(1)
            const text =
              (it.status === 'shared'
                ? `공유 창으로 넘겼습니다 · ${it.filename} (${sizeMb}MB)`
                : `PDF로 저장했습니다 · ${it.filename} (${sizeMb}MB)`) +
              (info?.formIncluded ? ' · 자동 채움 청구서 포함' : '') +
              (info?.notice ? ` · ${info.notice}` : '')
            next[it.insurer] = { ok: true, text }
          } else {
            next[it.insurer] = { ok: false, text: it.error ?? 'PDF를 저장하지 못했습니다.' }
          }
        }
        return next
      })
    } catch (e) {
      const message = e instanceof Error && e.message ? e.message : 'PDF를 저장하지 못했습니다.'
      setBulkResult({
        ok: false,
        mode: 'failed',
        items: list.map((insurer) => ({ insurer, filename: '', ok: false, status: 'failed', error: message })),
        successCount: 0,
        failedCount: total,
        cancelledCount: 0
      })
    } finally {
      setBulkBusy(false)
      setBulkProgress(null)
    }
  }

  /** 공식 양식이 2곳 이상이면 자동 채움 청구서를 한 PDF로 묶어 내려받는다(기존 기능 유지). */
  const downloadOfficialBatch = async (): Promise<void> => {
    if (officialTargets.length === 0 || batchBusy || formBusy) return
    setBatchBusy(true)
    setBatchNote(undefined)
    try {
      const { fillPdf, mergePdfs } = await import('@renderer/services/files/pdfFill')
      const parts: Uint8Array[] = []
      const failed: string[] = []
      for (const name of officialTargets) {
        const form = findForm(name)
        if (!form) continue
        const res = await buildFilledClaimFormPdf(form, buildValues(name), { download: downloadClaimForm, fill: fillPdf }, fillOpts)
        if (!res.ok || !res.bytes) {
          failed.push(res.error ? `${name} — ${res.error}` : name)
          continue
        }
        parts.push(res.bytes)
      }
      if (parts.length > 0) {
        const merged = await mergePdfs(parts)
        downloadClaimPdf(merged, `청구서_${insuredName || '고객'}_${parts.length}개사.pdf`)
      }
      setBatchNote(
        [parts.length ? `공식 양식 ${parts.length}곳을 한 PDF로 내려받았습니다.` : '', failed.length ? `만들지 못함: ${failed.join(' / ')}` : '']
          .filter(Boolean)
          .join(' · ')
      )
    } catch {
      setBatchNote('한꺼번에 뽑는 중 오류가 발생했습니다. 보험사별 [모바일팩스용 PDF 저장]을 이용해주세요.')
    }
    setBatchBusy(false)
  }

  const prevBtnCls =
    'inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-4 py-2.5 text-[14.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] sm:w-auto'

  return (
    <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5" aria-label="동의 · 서명 · 최종 PDF">
      <ClaimStepHeading
        step={4}
        title="동의 · 서명 · 최종 PDF"
        desc="동의 체크와 서명을 한 번만 하면 보험사별 청구서 PDF가 만들어집니다."
      />

      {/* 0) 담보별 청구 보험사 추천 — 청구비서 분석(analysisCompanies)이 있으면 Step 4 에서도 같은 카드를 쓴다 */}
      {recommendations.length > 0 ? (
        <ClaimRecommendationCard
          recommendations={recommendations}
          isInsurerSelected={isRecInsurerSelected}
          onToggleInsurer={toggleRecInsurer}
          onToggleAll={toggleAllRec}
          exportCount={exportReadyTargets.length}
          onSaveAll={() => void onSaveAllPdfs()}
          batchBusy={bulkBusy}
          batchProgress={bulkProgress}
          batchResult={bulkResult}
          claimDone={claimDone}
          onToggleClaimDone={(key) => setClaimDone((prev) => ({ ...prev, [key]: !prev[key] }))}
        />
      ) : null}

      {/* 1) 동의서 일괄 V체크 + 2) 서명 패드 — PC 2칸 나란히 (2027-01 새 디자인) */}
      <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-2xl border border-[#e2e8f0] p-3.5">
          <StepMini n={1} title="동의서 체크" />
          <label className="mt-2.5 flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-xl border border-[#cfe3ff] bg-[#f5f9ff] px-3 py-3">
            <input
              type="checkbox"
              checked={ws.consentChecked}
              onChange={(e) => setClaimConsentChecked(e.target.checked)}
              className="mt-0.5 h-5 w-5 shrink-0 accent-[#2272eb]"
            />
            <span className="text-[14px] leading-5 text-[#334155]">
              <b className="text-[#0e1e3a]">동의서 일괄 V체크</b>
              <span className="ml-1 rounded-md bg-[#e8f3ff] px-1.5 py-0.5 text-[11.5px] font-bold text-[#1b64da]">기본 켜짐</span>
              <span className="mt-0.5 block text-[12.5px] leading-5 text-[#64748b]">
                하단 동의서의 ‘동의함 □’ 칸을 한 번에 체크합니다. 끄면 동의 칸을 비워 둡니다.
              </span>
            </span>
          </label>
        </div>
        <div className="rounded-2xl border border-[#e2e8f0] p-3.5">
          <StepMini n={2} title="서명" sub="한 번 쓰면 모든 보험사 서명란에 들어갑니다" />
          <div className="mt-2.5">
            <SignaturePad
              value={ws.signatureDataUrl}
              onChange={setClaimSignatureDataUrl}
              hint="본인(서명권자)이 직접 서명한 이미지가 모든 청구서 서명란에 들어갑니다 · 서명·주민번호 뒷자리는 기기에 저장하지 않습니다(새로고침 시 초기화)"
            />
          </div>
        </div>
      </div>

      {/* 3) 보험사별 원클릭 액션 리스트 */}
      <div className="mb-2.5 mt-5 flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
        <StepMini n={3} title="보험사별 보내기" sub="PDF 저장은 이 기기에서 무료 · 엔팩스는 PC 워커가 대신 발송" />
        <span className="text-[12.5px] font-semibold text-[#64748b]">
          {targets.length}곳 · 첨부 서류 {faxableFiles.length}개{excludedCount > 0 ? ` (증권·약관 ${excludedCount}개 제외)` : ''}
        </span>
      </div>

      {targets.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#cbd5e1] bg-[#f8fafc] px-3 py-8 text-center">
          <p className="text-[14.5px] font-bold text-[#0e1e3a]">아직 고른 보험사가 없습니다.</p>
          <p className="mt-1 text-[13px] text-[#64748b]">보험사를 고르면 여기에 보험사별 양식·팩스번호·PDF 저장 버튼이 나옵니다.</p>
          {onPrev ? (
            <button type="button" onClick={onPrev} className={`${prevBtnCls} mt-3`}>
              <ArrowLeft className="h-4 w-4" /> 서류·분석으로
            </button>
          ) : null}
        </div>
      ) : (
        <ul className="space-y-2.5">
          {targets.map((name) => {
            const form = findForm(name)
            const fx = findFax(name)
            const fxNote = fx ? undefined : noFixedFaxNote(name)
            const pickerItem = markByKey.get(normalizeInsurerName(name))
            const logoFailed = failedLogos[name]
            const bits: string[] = []
            if (hasFiles) bits.push(`첨부 서류 ${faxableFiles.length}개`)
            if (form) bits.push(insuredName ? '자동 채움 청구서 1장' : '자동 채움 청구서 (성명 입력 필요)')
            const summary = bits.length > 0 ? bits.join(' + ') : '저장할 서류 없음'
            const canExport = exporting === null && (hasFiles || (Boolean(form) && Boolean(insuredName)))
            const expState = exportStates[name]
            // 엔팩스 발송 가능 여부는 ‘공식 등록·검증된 FAX 번호’가 있을 때만 참 — 미확인은 버튼 비활성
            const enfaxOk = Boolean(fx) && isVerifiedEnfaxFax(fx?.fax)
            const enfaxReq = enfaxRequests[name]
            const enfaxDisp = enfaxReq ? enfaxStatusDisplay(enfaxReq.status, enfaxReq.resultNote) : null
            const enfaxBusyThis = enfaxBusy === name
            const enfaxErr = enfaxErrors[name]
            const formAsk = canManageForms ? '아래 ‘관리자: 공식 양식 PDF 등록’에서 등록하세요.' : '총무·대표에게 양식 등록을 요청하세요.'
            const cardNote: { text: string; warn: boolean } | null = !form
              ? hasFiles
                ? { text: `공식 양식 미등록 — 지금은 첨부 서류만 PDF로 저장됩니다. ${formAsk}`, warn: true }
                : { text: `공식 양식 미등록 · 첨부 서류 없음 — 저장할 게 없습니다. 서류를 올리거나 ${formAsk}`, warn: true }
              : !insuredName
                ? { text: '성명을 입력하면 자동 채움 청구서가 함께 들어갑니다(첨부 서류만 저장할 수 있습니다).', warn: false }
                : null
            return (
              <li key={name} className="rounded-2xl border border-[#e2e8f0] bg-white p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:p-4">
                {/* 헤더 — [로고] 보험사 · 공식 양식 · FAX [번호 복사] */}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    {pickerItem?.logo && !logoFailed ? (
                      <>
                        <img
                          src={`/insurer-logos/${pickerItem.logo}`}
                          alt=""
                          loading="lazy"
                          draggable={false}
                          onError={() => setFailedLogos((prev) => ({ ...prev, [name]: true }))}
                          className="h-6 max-w-[84px] shrink-0 object-contain object-left"
                        />
                        {/* 로고(워드마크)가 회사명을 담고 있어 화면에는 한 번만 보이게 하고 이름은 접근성용으로만 둔다 */}
                        <span className="sr-only">{name}</span>
                      </>
                    ) : (
                      <>
                        <span
                          aria-hidden="true"
                          className="flex h-6 shrink-0 items-center justify-center rounded-lg px-1.5 text-[12px] font-extrabold leading-none"
                          style={{
                            minWidth: 24,
                            background: `${pickerItem?.color ?? '#2272eb'}16`,
                            color: pickerItem?.color ?? '#2272eb'
                          }}
                        >
                          {pickerItem?.mark ?? monogram(name)}
                        </span>
                        <span className="text-[15px] font-extrabold text-[#0e1e3a]">{name || '보험사 미상'}</span>
                      </>
                    )}
                    {form ? (
                      <span className="rounded-md border border-[#b3d4ff] bg-[#e8f3ff] px-1.5 py-0.5 text-[11.5px] font-bold leading-none text-[#1b64da]">
                        공식 양식
                      </span>
                    ) : (
                      <span className="rounded-md border border-[#fcd34d] bg-[#fef3c7] px-1.5 py-0.5 text-[11.5px] font-bold leading-none text-[#92400e]">
                        공식 양식 미등록
                      </span>
                    )}
                    {fx ? (
                      <span className="text-[13px] font-bold tabular-nums text-[#334155]" title={fx.memo || fx.label || undefined}>
                        FAX {fx.fax}
                      </span>
                    ) : fxNote ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11.5px] font-bold text-amber-800" title={fxNote}>
                        {fxNote}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11.5px] font-bold text-rose-600">
                        <AlertTriangle className="h-3 w-3" /> 팩스번호 미등록
                      </span>
                    )}
                    {fx ? (
                      <button
                        type="button"
                        onClick={() => onCopyFax(name, fx.fax)}
                        className={[
                          'inline-flex min-h-[44px] items-center gap-1 rounded-lg border px-2.5 text-[12px] font-bold transition sm:min-h-[36px]',
                          copyStates[name] === 'ok'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : 'border-[#cbd5e1] bg-white text-[#334155] hover:border-[#2272eb]'
                        ].join(' ')}
                      >
                        {copyStates[name] === 'ok' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        {copyStates[name] === 'ok' ? '복사됨' : '번호 복사'}
                      </button>
                    ) : null}
                    {copyStates[name] === 'fail' ? <span className="text-[11.5px] font-bold text-rose-600">복사 실패</span> : null}
                  </div>
                </div>

                {/* 본문 — 첨부 서류 N개 + 자동 채움 청구서 1장 → 2택: ① PDF 저장(무료) · ② 📠 엔팩스로 보내기(PC 워커)
                    솔라피 유료 팩스 UI 는 PAID_FAX_UI_ENABLED=false 로 계속 OFF. */}
                <div className="mt-3 border-t border-[#f1f5f9] pt-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[13.5px] font-bold text-[#334155]">
                    <FileDown className="h-4 w-4 text-[#64748b]" aria-hidden="true" />
                    {summary}
                  </span>
                  <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:items-center">
                    <button
                      type="button"
                      onClick={() => void onExportPdf(name, form)}
                      disabled={!canExport}
                      className={[
                        'inline-flex min-h-[44px] flex-1 basis-[calc(50%-0.25rem)] items-center justify-center gap-1 whitespace-nowrap rounded-xl px-2 py-2 text-[13px] font-extrabold transition sm:flex-none sm:basis-auto sm:gap-1.5 sm:px-3.5 sm:text-[13.5px]',
                        canExport ? 'bg-[#2272eb] text-white hover:brightness-110' : 'cursor-not-allowed bg-[#e2e8f0] text-[#64748b]'
                      ].join(' ')}
                    >
                      {exporting === name ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />}
                      {exporting === name ? 'PDF 만드는 중…' : '모바일팩스용 PDF 저장'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onPrepareEnfax(name, form, fx)}
                      disabled={!canExport || !enfaxOk || enfaxBusy !== null || enfaxConfirm !== null}
                      aria-disabled={!canExport || !enfaxOk || enfaxBusy !== null || enfaxConfirm !== null}
                      title={enfaxOk ? `${name} 공식 FAX ${fx?.fax} 로 엔팩스 발송을 요청합니다.` : ENFAX_FAX_UNVERIFIED_NOTE}
                      className={[
                        'inline-flex min-h-[44px] flex-1 basis-[calc(50%-0.25rem)] items-center justify-center gap-1 whitespace-nowrap rounded-xl border px-2 py-2 text-[13px] font-extrabold transition sm:flex-none sm:basis-auto sm:gap-1.5 sm:px-3.5 sm:text-[13.5px]',
                        canExport && enfaxOk
                          ? 'border-[#2272eb] bg-white text-[#1b64da] hover:bg-[#e8f3ff]'
                          : 'cursor-not-allowed border-[#e2e8f0] bg-[#f1f5f9] text-[#94a3b8]'
                      ].join(' ')}
                    >
                      {enfaxBusyThis ? <Loader2 className="h-4 w-4 animate-spin" /> : <span aria-hidden="true">📠</span>}
                      {enfaxBusyThis ? '준비 중…' : '엔팩스로 보내기'}
                    </button>
                  </div>
                  </div>
                  {!enfaxOk ? (
                    <p className="mt-1 text-[12.5px] font-semibold text-[#92400e]" data-enfax-unverified={name}>
                      {ENFAX_FAX_UNVERIFIED_NOTE}
                    </p>
                  ) : null}
                  {enfaxErr ? (
                    <p role="alert" className="mt-1.5 text-[12.5px] font-semibold text-rose-600">
                      {enfaxErr}
                    </p>
                  ) : null}
                  {enfaxReq && enfaxDisp ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2" role="status" aria-live="polite" data-enfax-status={enfaxReq.status}>
                      <span
                        className={[
                          'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] font-extrabold',
                          enfaxBadgeCls(enfaxDisp.tone)
                        ].join(' ')}
                      >
                        {enfaxReq.status === 'processing' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                        엔팩스 {enfaxDisp.label}
                      </span>
                      {enfaxReq.status === 'failed' ? (
                        <span className="min-w-0 break-words text-[12px] font-semibold text-rose-600">
                          {enfaxReq.resultNote || enfaxDisp.hint || 'PDF 저장으로 다시 보내 주세요.'}
                        </span>
                      ) : enfaxDisp.hint ? (
                        <span className="text-[12px] text-[#64748b]">{enfaxDisp.hint}</span>
                      ) : null}
                      {enfaxReq.status === 'pending' ? (
                        <button
                          type="button"
                          onClick={() => void onCancelEnfax(name)}
                          disabled={enfaxBusy !== null}
                          className="min-h-[32px] text-[12px] font-bold text-[#64748b] underline underline-offset-2 disabled:opacity-50"
                        >
                          요청 취소
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {form ? (
                  <div className="mt-2">
                    <button
                      type="button"
                      onClick={() => onOpenForm(form)}
                      disabled={formBusy}
                      className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-3.5 py-2 text-[13.5px] font-bold text-[#334155] hover:border-[#2272eb] hover:bg-[#f1f5f9] disabled:opacity-50"
                    >
                      {formBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSignature className="h-3.5 w-3.5" />}
                      양식 위치 직접 보기/편집
                    </button>
                  </div>
                ) : null}

                {/* 안내는 한 줄만 — 예전에는 양식 미등록·서류 없음 안내가 3~4줄 겹쳐 나왔다 */}
                {cardNote ? (
                  <p
                    className={[
                      'mt-2 rounded-lg px-2.5 py-1.5 text-[12.5px] font-semibold leading-5',
                      cardNote.warn ? 'bg-[#fef3c7] text-[#92400e]' : 'bg-[#f1f5f9] text-[#475569]'
                    ].join(' ')}
                  >
                    {cardNote.text}
                  </p>
                ) : null}
                {expState ? (
                  <p role="status" className={['mt-1.5 text-[12.5px] font-semibold', expState.ok ? 'text-[#065f46]' : 'text-rose-600'].join(' ')}>
                    {expState.ok ? '✓ ' : ''}
                    {expState.text}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}

      {officialTargets.length >= 2 ? (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => void downloadOfficialBatch()}
            disabled={batchBusy || formBusy || !insuredName}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl border border-[#93c5fd] bg-[#e8f3ff] px-4 py-3 text-[14.5px] font-extrabold text-[#1957c2] hover:border-[#2272eb] hover:bg-[#dbeafe] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {batchBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSignature className="h-4 w-4" />}
            공식 양식 {officialTargets.length}곳 한 PDF로 받기
          </button>
          {!insuredName ? <p className="mt-1 text-[12.5px] text-[#64748b]">피보험자 성명을 입력하면 한꺼번에 받기가 켜집니다.</p> : null}
          {batchNote ? (
            <p role="status" className="mt-1.5 rounded-xl border border-[#b3d4ff] bg-[#e8f3ff] px-3 py-2 text-[13px] font-semibold text-[#1957c2]">
              {batchNote}
            </p>
          ) : null}
        </div>
      ) : null}

      {formNote ? (
        <p role="status" className="mt-3 rounded-xl border border-[#b3d4ff] bg-[#e8f3ff] px-3 py-2 text-[13px] font-semibold text-[#1957c2]">
          {formNote}
        </p>
      ) : null}

      <p className="mt-3 text-[12.5px] leading-5 text-[#64748b]">
        서명 이미지·주민번호 뒷자리는 기기에 저장하지 않습니다. PDF는 이 기기에서 바로 만들며, 엔팩스로 보내기를 고른 경우에만 보관함에 올립니다.
      </p>

      {adminSection}

      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        {onPrev ? (
          <button type="button" onClick={onPrev} className={prevBtnCls}>
            <ArrowLeft className="h-4 w-4" /> 이전: 서류
          </button>
        ) : (
          <span />
        )}
        {onGoToStep1 ? (
          <button
            type="button"
            onClick={onGoToStep1}
            className="text-[13px] font-bold text-[#1b64da] underline-offset-4 hover:underline"
          >
            1단계 고객·사고로 돌아가기
          </button>
        ) : null}
      </div>

      {/* 📠 엔팩스로 보내기 확인 모달 1회 — 수신 보험사·팩스번호·파일명을 보여 주고 요청한다. */}
      {enfaxConfirm ? (
        <div
          className="fixed inset-0 z-[80] flex items-end justify-center bg-black/60 p-3 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="enfax-confirm-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white p-4 text-[#0e1e3a] shadow-xl sm:p-5">
            <h3 id="enfax-confirm-title" className="text-[16px] font-extrabold text-[#0e1e3a]">
              📠 엔팩스로 보내기 확인
            </h3>
            <p className="mt-1 text-[12.5px] leading-5 text-[#64748b]">
              아래 내용으로 PC 엔팩스 워커에 발송을 요청합니다. 워커가 켜져 있으면 곧 보내고, 꺼져 있으면 ‘대기 중’으로 남습니다.
            </p>
            <dl className="mt-3 space-y-1.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2.5 text-[13px]">
              <div className="flex gap-2">
                <dt className="w-[74px] shrink-0 font-bold text-[#64748b]">수신 보험사</dt>
                <dd className="min-w-0 break-words font-extrabold text-[#0e1e3a]">{enfaxConfirm.insurer}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[74px] shrink-0 font-bold text-[#64748b]">팩스번호</dt>
                <dd className="font-extrabold tabular-nums text-[#0e1e3a]">{enfaxConfirm.fax}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[74px] shrink-0 font-bold text-[#64748b]">파일명</dt>
                <dd className="min-w-0 break-all font-semibold text-[#0e1e3a]">{enfaxConfirm.filename}</dd>
              </div>
              <div className="flex gap-2">
                <dt className="w-[74px] shrink-0 font-bold text-[#64748b]\">포함</dt>
                <dd className="font-semibold text-[#0e1e3a]">
                  {[
                    enfaxConfirm.formIncluded ? '자동 채움 청구서 1장' : '',
                    enfaxConfirm.docsCount > 0 ? `첨부 서류 ${enfaxConfirm.docsCount}개` : ''
                  ]
                    .filter(Boolean)
                    .join(' + ') || '청구서 PDF'}
                </dd>
              </div>
            </dl>
            {enfaxConfirm.notice ? (
              <p role="alert" className="mt-2 break-words rounded-xl border border-[#fcd34d] bg-[#fef3c7] px-3 py-2 text-[12.5px] font-semibold leading-5 text-[#92400e]">
                {enfaxConfirm.notice}
              </p>
            ) : null}
            <p className="mt-2 text-[12px] leading-5 text-[#64748b]">
              요금은 엔팩스 잔여 씨앗에서 장당 차감됩니다. 보내지 않으려면 [취소]를 누르세요.
            </p>
            <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" onClick={() => setEnfaxConfirm(null)} disabled={enfaxBusy !== null} className={prevBtnCls}>
                취소
              </button>
              <button
                type="button"
                onClick={() => void onConfirmEnfax()}
                disabled={enfaxBusy !== null}
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#2272eb] px-5 py-3 text-[15px] font-extrabold text-white hover:brightness-110 disabled:opacity-60 sm:w-auto"
              >
                {enfaxBusy !== null ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                📠 엔팩스로 보내기
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}

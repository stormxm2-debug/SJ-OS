import { useEffect, useMemo, useState } from 'react'
import {
  Printer,
  Loader2,
  AlertTriangle,
  CheckCircle2,
  Building2,
  FileText,
  History,
  RefreshCw,
  RotateCcw,
  FileDown,
  Copy,
  Check
} from 'lucide-react'
import { copyText } from '@renderer/services/share/clipboard'
import { saveClaimPdf } from '@renderer/services/insurance-claim/claimPdfBundle'
import {
  buildInsurerClaimPdf,
  claimPdfBatchProgressMessage,
  saveClaimPdfsBatch,
  type ClaimPdfBatchItemResult,
  type ClaimPdfBatchResult,
  type SaveClaimPdfItem
} from '@renderer/services/insurance-claim/claimPdfExport'
import {
  buildClaimRecommendations,
  matchingInsurerNames,
  recommendedInsurerNames
} from '@renderer/services/insurance-claim/claimCoverageRecommendation'
import { listClaimForms, type InsurerClaimForm } from '@renderer/services/insurance-claim/claimFormLibrary'
import {
  buildClaimFormValues,
  filledClaimFieldLabels,
  findClaimForm
} from '@renderer/services/insurance-claim/claimFormFill'
import {
  claimDraftFromWorkspace,
  getClaimWorkspaceState,
  setClaimConsentChecked,
  setClaimRrnBack,
  setClaimSignatureDataUrl,
  useClaimWorkspace
} from '@renderer/services/insurance-claim/claimWorkspaceStore'
import type { ClaimExpertResult } from '@renderer/services/insurance-claim/claimExpertService'
import {
  buildInsurerFaxMap,
  createAndSendFax,
  findInsurerFax,
  listInsurerFax,
  listMyFaxSubmissions,
  measureFaxFiles,
  noFixedFaxNote,
  retryFaxSubmission,
  suggestRouting,
  type FaxFileMeasurement,
  type FaxSubmissionSummary,
  type FaxTargetStatus,
  type InsurerFax,
  type SendFaxResult
} from '@renderer/services/insurance-claim/claimFaxService'
import type { CustomerRecord } from '@shared/commercial/models'
import { MAX_TOTAL_B64, checkFaxCapacity, estimateBase64Length, formatB64Mb } from '@shared/insurance/faxLimit'
import { useSession } from '@renderer/navigation/SessionContext'
import { isAdminRole } from '@renderer/navigation/roleAccess'
import InsurerFaxManagerCard from '@renderer/components/insurance-claim/InsurerFaxManagerCard'
import ClaimRecommendationCard from '@renderer/components/insurance-claim/ClaimRecommendationCard'
import SignaturePad from '@renderer/components/insurance-claim/SignaturePad'
import { countFilePages, faxCost, formatWon } from '@renderer/services/insurance-claim/faxPages'

const MAX_TARGETS = 3

/**
 * 유료 자동팩스(Solapi) UI 스위치.
 * 현재는 비용이 발생하는 자동팩스는 연동하지 않고, 무료 모바일팩스용
 * "PDF 저장 · 팩스번호 복사" 흐름만 기본 화면으로 쓴다.
 * 기존 발송 코드(send-claim-fax·동의·이력·재시도)는 그대로 남겨 두었으니,
 * 추후 다시 켤 때 이 값만 true 로 바꾼다.
 */
const PAID_FAX_UI_ENABLED: boolean = false

const TARGET_STATUS_LABEL: Record<FaxTargetStatus['status'], string> = {
  queued: '대기',
  sending: '발송중',
  sent: '접수됨',
  failed: '실패'
}

const TARGET_STATUS_CLASS: Record<FaxTargetStatus['status'], string> = {
  queued: 'border-slate-200 bg-slate-50 text-slate-600',
  sending: 'border-sky-200 bg-sky-50 text-sky-700',
  sent: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  failed: 'border-rose-200 bg-rose-50 text-rose-600'
}

/**
 * 청구서류 모바일팩스용 PDF 저장 패널 — 청구비서 분석 결과 아래에 붙는다.
 * AI 분석의 회사·서류 분류로 "회사별 필요한 서류만" 자동 배정하고,
 * 보험사별로 체크한 서류를 1개의 PDF로 묶어 저장(PC)·공유(모바일)하며
 * 등록된 팩스번호를 복사해 무료 모바일팩스에 넣게 한다(비용 없음).
 * 유료 자동팩스(Solapi) 발송 UI 는 PAID_FAX_UI_ENABLED 로 기본 숨김(코드는 유지).
 */
export default function ClaimFaxPanel({
  result,
  files,
  customer,
  analysisId
}: {
  result: ClaimExpertResult
  files: File[]
  customer: CustomerRecord | null
  /** 연결할 청구비서 분석(claim_analyses.id) — 있으면 제출 이력에 기록. */
  analysisId?: string | null
}): JSX.Element {
  const { session } = useSession()
  const admin = isAdminRole(session.role)
  // ③ 보험금 청구서와 공유하는 공용 메모리 저장소 — 주민 뒷자리·서명·동의 V체크·최근 입력을 두 번 입력하지 않는다.
  // (주민 뒷자리·서명은 메모리 전용 — 새로고침 시 초기화)
  const ws = useClaimWorkspace()
  const consentChecks = ws.consentChecked
  const signatureDataUrl = ws.signatureDataUrl
  const rrnBack = ws.rrnBack
  const claimDraft = useMemo(() => claimDraftFromWorkspace(ws), [ws])

  const fileNames = useMemo(() => files.map((f) => f.name), [files])
  const plan = useMemo(() => suggestRouting(result, fileNames), [result, fileNames])

  const [faxList, setFaxList] = useState<InsurerFax[]>([])
  const [configured, setConfigured] = useState(true)

  // 보험사 공식 청구서 양식(자동 채움용) — 등록된 보험사는 모바일팩스용 PDF 맨 앞장에 자동으로 넣는다.
  const [claimForms, setClaimForms] = useState<InsurerClaimForm[]>([])
  const [claimFormsChecked, setClaimFormsChecked] = useState(false)
  const [formInclude, setFormInclude] = useState<Record<string, boolean>>({})
  // 빠른도구 ③ 보험금 청구서의 최근 입력 — 공용 저장소에서 바로 읽는다(같은 값 공유, 두 번 입력 없음).
  // 보험사명 정규화 키로 매칭 — "삼성화재해상보험(주)"로 "삼성화재" 등록을 찾는다
  const faxByInsurer = useMemo(() => buildInsurerFaxMap(faxList), [faxList])

  // 회사 선택 + 회사별 서류 선택
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [fileSel, setFileSel] = useState<Record<string, Set<number>>>({})
  const [consent, setConsent] = useState(false)
  const [note, setNote] = useState('')
  // 동의서 ‘동의함 □’ 일괄 V체크(기본 ON) · 서명 이미지와 주민번호 뒷자리는 공용 저장소(메모리 전용, 저장 금지)
  const claimFillOpts = { consentChecks, signatureDataUrl }

  // 무료 모바일팩스 흐름 — 보험사별 PDF 저장·번호 복사 상태
  const [exporting, setExporting] = useState<string | null>(null)
  const [exportStates, setExportStates] = useState<Record<string, { ok: boolean; text: string }>>({})
  const [copyStates, setCopyStates] = useState<Record<string, 'ok' | 'fail'>>({})

  // 담보별 추천 카드 — 보험사별 PDF 일괄 저장 · 청구 완료 체크(메모리 상태, 새로고침 시 초기화)
  const recommendations = useMemo(() => buildClaimRecommendations(result), [result])
  const recommendedNames = useMemo(() => recommendedInsurerNames(recommendations), [recommendations])
  const [batchBusy, setBatchBusy] = useState(false)
  const [batchProgress, setBatchProgress] = useState<{ index: number; total: number; message: string } | null>(null)
  const [batchResult, setBatchResult] = useState<ClaimPdfBatchResult | null>(null)
  const [claimDone, setClaimDone] = useState<Record<string, boolean>>({})

  const [sending, setSending] = useState(false)
  const [sendMsg, setSendMsg] = useState('')
  const [warnMsg, setWarnMsg] = useState('')
  const [notConfigured, setNotConfigured] = useState(false)
  const [statuses, setStatuses] = useState<{ insurer: string; ok: boolean; error?: string }[] | null>(null)

  // 발송 전 실제 base64 용량 측정(압축 포함) — 유료 자동팩스 UI를 켤 때만
  const [measured, setMeasured] = useState<FaxFileMeasurement[]>([])
  const [measuring, setMeasuring] = useState(PAID_FAX_UI_ENABLED && files.length > 0)
  useEffect(() => {
    let alive = true
    if (!PAID_FAX_UI_ENABLED || files.length === 0) {
      setMeasured([])
      setMeasuring(false)
      return
    }
    setMeasuring(true)
    setMeasured([])
    void measureFaxFiles(files).then((m) => {
      if (!alive) return
      setMeasured(m)
      setMeasuring(false)
    })
    return () => {
      alive = false
    }
  }, [files])

  // 내 팩스 접수 이력
  const [history, setHistory] = useState<FaxSubmissionSummary[]>([])
  const [historyConfigured, setHistoryConfigured] = useState(true)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyErr, setHistoryErr] = useState('')
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [retryMsgs, setRetryMsgs] = useState<Record<string, string>>({})

  const refreshFax = (): void => {
    void listInsurerFax().then((r) => {
      setFaxList(r.items)
      setConfigured(r.configured)
    })
  }
  const refreshHistory = (): void => {
    setHistoryLoading(true)
    void listMyFaxSubmissions(5).then((r) => {
      setHistory(r.items)
      setHistoryConfigured(r.configured)
      setHistoryErr(r.error ?? '')
      setHistoryLoading(false)
    })
  }
  useEffect(refreshFax, [])
  useEffect(() => {
    let alive = true
    void listClaimForms().then((items) => {
      if (!alive) return
      setClaimForms(items)
      setClaimFormsChecked(true)
    })
    return () => {
      alive = false
    }
  }, [])
  useEffect(() => {
    if (PAID_FAX_UI_ENABLED) refreshHistory()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 라우팅 추천으로 초기 선택값 세팅(회사 처음 3개, 추천 서류 체크)
  useEffect(() => {
    const sel: Record<string, boolean> = {}
    const fsel: Record<string, Set<number>> = {}
    plan.perCompany.forEach((c, idx) => {
      // 무료 PDF 저장 흐름에서는 모든 보험사를 기본 선택(개수 제한 없음)
      sel[c.insurer] = PAID_FAX_UI_ENABLED ? idx < MAX_TARGETS : true
      fsel[c.insurer] = new Set(c.fileIndexes)
    })
    setSelected(sel)
    setFileSel(fsel)
    setExportStates({})
    setCopyStates({})
    setFormInclude({})
    setBatchResult(null)
    setBatchProgress(null)
    setClaimDone({})
  }, [plan])

  const selectedCount = Object.values(selected).filter(Boolean).length

  const toggleCompany = (insurer: string): void => {
    setSelected((prev) => {
      const next = { ...prev }
      if (next[insurer]) next[insurer] = false
      else {
        if (PAID_FAX_UI_ENABLED && selectedCount >= MAX_TARGETS) return prev // 유료 동시 접수 3개 초과 차단
        next[insurer] = true
      }
      return next
    })
  }

  const toggleFile = (insurer: string, idx: number): void => {
    setFileSel((prev) => {
      const set = new Set(prev[insurer] ?? [])
      if (set.has(idx)) set.delete(idx)
      else set.add(idx)
      return { ...prev, [insurer]: set }
    })
  }

  /** 큰 파일을 모든 회사 선택에서 한 번에 뺀다(용량 초과 안내의 [빼기]). */
  const excludeFileEverywhere = (idx: number): void => {
    setFileSel((prev) => {
      const next: Record<string, Set<number>> = {}
      for (const [insurer, set] of Object.entries(prev)) {
        const copy = new Set(set)
        copy.delete(idx)
        next[insurer] = copy
      }
      return next
    })
  }

  const targets = plan.perCompany
    .filter((c) => selected[c.insurer])
    .map((c) => ({ insurer: c.insurer, fileIndexes: [...(fileSel[c.insurer] ?? new Set())] }))

  // 실제로 보낼 서류(선택한 회사들이 참조하는 파일)만 용량 계산
  const usedIndexes = [...new Set(targets.flatMap((t) => t.fileIndexes))].sort((a, b) => a - b)
  const capacityItems = usedIndexes.map((i) => ({
    index: i,
    name: fileNames[i] ?? files[i]?.name ?? `파일 ${i + 1}`,
    b64:
      measured[i] && !measured[i].error ? measured[i].b64 : estimateBase64Length(files[i]?.size ?? 0)
  }))
  const capacity = checkFaxCapacity(capacityItems)
  const measureErrors = usedIndexes
    .map((i) => measured[i])
    .filter((m): m is FaxFileMeasurement => Boolean(m?.error))
    .map((m) => m.error as string)

  // 파일별 장수(PDF 페이지 수, 사진 1장) → 이번 발송 예상 장수·사용료(FC 부담)
  const [filePages, setFilePages] = useState<number[]>([])
  useEffect(() => {
    let alive = true
    void Promise.all(files.map((f) => countFilePages(f))).then((p) => alive && setFilePages(p))
    return () => {
      alive = false
    }
  }, [files])
  const estPages = targets.reduce((n, t) => n + t.fileIndexes.reduce((m, i) => m + (filePages[i] ?? 1), 0), 0)

  const canSend =
    consent &&
    targets.some((t) => t.fileIndexes.length > 0) &&
    !sending &&
    !measuring &&
    !capacity.overLimit &&
    measureErrors.length === 0

  const onSend = async (): Promise<void> => {
    if (capacity.overLimit || measureErrors.length > 0) return
    setSending(true)
    setSendMsg('')
    setWarnMsg('')
    setNotConfigured(false)
    setStatuses(null)
    const res: SendFaxResult = await createAndSendFax({
      files,
      targets,
      customerId: customer?.id ?? null,
      customerName: customer?.name ?? null,
      analysisId: analysisId ?? null,
      consent,
      note,
      fileDocTypes: plan.fileDocTypes
    })
    setSending(false)
    if (res.submissionId) refreshHistory()
    if (res.warnings && res.warnings.length > 0) setWarnMsg(res.warnings.join(' '))
    if (res.code === 'NOT_CONFIGURED') {
      setNotConfigured(true)
      return
    }
    if (res.results) setStatuses(res.results)
    if (!res.ok) {
      setSendMsg(res.error ?? '팩스 발송에 실패했습니다.')
      return
    }
    setSendMsg('')
  }

  const onRetry = async (submissionId: string): Promise<void> => {
    setRetryingId(submissionId)
    setRetryMsgs((prev) => ({ ...prev, [submissionId]: '' }))
    const res = await retryFaxSubmission(submissionId)
    setRetryingId(null)
    if (res.ok) {
      const warn = res.warnings && res.warnings.length > 0 ? res.warnings.join(' ') : ''
      setRetryMsgs((prev) => ({ ...prev, [submissionId]: warn }))
    } else {
      setRetryMsgs((prev) => ({ ...prev, [submissionId]: res.error ?? '재시도에 실패했습니다.' }))
    }
    refreshHistory()
  }

  /** 등록 팩스번호를 클립보드로 복사(실패 시 execCommand 폴백은 copyText 내부에서 처리). */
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

  /** 추천 보험사(정규화 병합 이름) ↔ 라우팅 회사명(plan.perCompany) 매칭 — 칩 토글이 회사 선택(selected)과 동기화된다. */
  const planInsurerNames = useMemo(() => plan.perCompany.map((c) => c.insurer), [plan])

  const matchedPlanNames = (recInsurer: string): string[] =>
    matchingInsurerNames(recInsurer, planInsurerNames)

  const isRecInsurerSelected = (recInsurer: string): boolean =>
    matchedPlanNames(recInsurer).some((n) => Boolean(selected[n]))

  const toggleRecInsurer = (recInsurer: string): void => {
    const names = matchedPlanNames(recInsurer)
    if (names.length === 0) return
    setSelected((prev) => {
      const anyOn = names.some((n) => prev[n])
      const count = Object.values(prev).filter(Boolean).length
      if (PAID_FAX_UI_ENABLED && !anyOn && count >= MAX_TARGETS) return prev
      const next = { ...prev }
      for (const n of names) next[n] = !anyOn
      return next
    })
  }

  const toggleAllRecInsurers = (select: boolean): void => {
    setSelected((prev) => {
      const next = { ...prev }
      for (const name of recommendedNames) {
        for (const n of matchedPlanNames(name)) next[n] = select
      }
      return next
    })
  }

  /** 이 보험사에 저장할 것이 있는지(체크한 서류 1개 이상 또는 자동 채움 청구서 포함). */
  const isExportReady = (insurer: string): boolean => {
    if ((fileSel[insurer]?.size ?? 0) > 0) return true
    const form = findClaimForm(claimForms, insurer)
    if (!form) return false
    if (!(formInclude[insurer] ?? true)) return false
    const values = buildClaimFormValues({ customer, draft: claimDraft, insurer, docs: result.docs, rrnBack })
    return Boolean(values.insuredName?.trim())
  }

  /** 선택된 보험사 중 실제로 PDF를 만들 수 있는 회사(저장 버튼 숫자·일괄 저장 대상). */
  const exportReadyTargets = planInsurerNames.filter((name) => Boolean(selected[name]) && isExportReady(name))

  const clearExportState = (insurer: string): void => {
    setExportStates((prev) => {
      if (!(insurer in prev)) return prev
      const next = { ...prev }
      delete next[insurer]
      return next
    })
  }

  /**
   * 보험사 1곳 — 체크한 서류(이미지·PDF)를 1개의 PDF로 병합해 저장(PC) 또는 공유(모바일).
   * 전부 이 기기에서 처리하며 서버 호출·요금이 없다. 실제 PDF 생성은 공용 서비스(claimPdfExport)가 한다.
   */
  const onExportPdf = async (insurer: string): Promise<void> => {
    if (exporting) return
    const idxs = [...(fileSel[insurer] ?? new Set<number>())]
      .filter((i) => Number.isInteger(i) && i >= 0 && i < files.length)
      .sort((a, b) => a - b)
    const form = findClaimForm(claimForms, insurer)
    const includeForm = Boolean(form) && (formInclude[insurer] ?? true)
    // 내보내기 직전에 공용 저장소의 최신 입력값을 다시 읽어 쓴다.
    const freshDraft = claimDraftFromWorkspace(getClaimWorkspaceState())
    setExporting(insurer)
    clearExportState(insurer)
    try {
      const built = await buildInsurerClaimPdf({
        insurer,
        customer,
        draft: freshDraft,
        docs: result.docs,
        rrnBack,
        forms: claimForms,
        includeForm,
        fillOpts: claimFillOpts,
        files,
        fileIndexes: idxs
      })
      if (built.empty) return // 저장할 서류·청구서 없음 — 조용히 무시(기존 동작)
      if (!built.ok || !built.bytes || !built.filename) {
        throw new Error(built.error ?? 'PDF를 만들지 못했습니다.')
      }
      const res = await saveClaimPdf(built.bytes, built.filename)
      if (res.mode === 'cancelled') return // 공유 취소는 조용히 무시
      const sizeMb = (built.bytes.byteLength / 1024 / 1024).toFixed(1)
      const text =
        (res.mode === 'share'
          ? `공유 창으로 넘겼습니다 · ${built.filename} (${sizeMb}MB)`
          : `PDF로 저장했습니다 · ${built.filename} (${sizeMb}MB)`) +
        (built.formIncluded ? ' · 자동 채움 청구서 포함' : '') +
        (built.notice ? ` · ${built.notice}` : '')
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
   * [보험사별 PDF N개 한 번에 저장] — 선택된 보험사를 순서대로 하나씩 만들고(메모리 보호),
   * 모바일은 다중 파일 공유창 1회 / PC는 300~400ms 간격 순차 다운로드로 넘긴다.
   */
  const onSaveAllPdfs = async (): Promise<void> => {
    if (batchBusy) return
    const targets = [...exportReadyTargets]
    if (targets.length === 0) return
    const total = targets.length
    setBatchBusy(true)
    setBatchResult(null)
    setBatchProgress({
      index: 1,
      total,
      message: claimPdfBatchProgressMessage(targets[0], 1, total, 'build')
    })
    const built: SaveClaimPdfItem[] = []
    const builtInfo: Record<string, { size: number; formIncluded: boolean; notice?: string }> = {}
    const failedBuilds = new Map<string, ClaimPdfBatchItemResult>()
    try {
      for (let i = 0; i < total; i += 1) {
        const insurer = targets[i]
        setBatchProgress({
          index: i + 1,
          total,
          message: claimPdfBatchProgressMessage(insurer, i + 1, total, 'build')
        })
        const idxs = [...(fileSel[insurer] ?? new Set<number>())]
          .filter((n) => Number.isInteger(n) && n >= 0 && n < files.length)
          .sort((a, b) => a - b)
        const form = findClaimForm(claimForms, insurer)
        const includeForm = Boolean(form) && (formInclude[insurer] ?? true)
        const freshDraft = claimDraftFromWorkspace(getClaimWorkspaceState())
        const out = await buildInsurerClaimPdf({
          insurer,
          customer,
          draft: freshDraft,
          docs: result.docs,
          rrnBack,
          forms: claimForms,
          includeForm,
          fillOpts: claimFillOpts,
          files,
          fileIndexes: idxs
        })
        if (out.ok && out.bytes && out.filename) {
          built.push({ insurer, bytes: out.bytes, filename: out.filename })
          builtInfo[insurer] = {
            size: out.bytes.byteLength,
            formIncluded: out.formIncluded,
            notice: out.notice
          }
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
          ? await saveClaimPdfsBatch(built, (p) =>
              setBatchProgress({ index: p.index, total: p.total, message: p.message })
            )
          : null

      // 최종 결과 — 보험사 순서 유지(빌드 실패 + 저장 결과)
      const savedByInsurer = new Map((saveRes?.items ?? []).map((it) => [it.insurer, it]))
      const items: ClaimPdfBatchItemResult[] = targets.map((insurer) => {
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
      const final: ClaimPdfBatchResult = {
        ok: failedCount === 0 && successCount > 0,
        mode: saveRes?.mode ?? 'failed',
        items,
        successCount,
        failedCount,
        cancelledCount
      }
      setBatchResult(final)

      // 보험사별 상세 카드의 결과 문구도 함께 갱신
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
      // 예기치 못한 오류 — 조용히 끝나지 않게 보험사별 실패로 표시한다.
      const message = e instanceof Error && e.message ? e.message : 'PDF를 저장하지 못했습니다.'
      setBatchResult({
        ok: false,
        mode: 'failed',
        items: targets.map((insurer) => ({
          insurer,
          filename: '',
          ok: false,
          status: 'failed',
          error: message
        })),
        successCount: 0,
        failedCount: targets.length,
        cancelledCount: 0
      })
    } finally {
      setBatchBusy(false)
      setBatchProgress(null)
    }
  }

  const noCompanies = plan.perCompany.length === 0

  return (
    <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5">
      <div className="mb-1 flex items-center gap-1.5">
        <FileDown className="h-4 w-4 text-[#1b64da]" />
        <h3 className="text-sm font-extrabold text-[#0e1e3a]">모바일팩스용 PDF 저장 · 번호 복사</h3>
      </div>
      <p className="mb-3 text-[12px] leading-5 text-[#64748b]">
        AI가 분석한 회사·담보에 맞춰 <b className="text-[#334155]">회사별로 필요한 서류만</b> 자동 배정했습니다. 보험사별{' '}
        <b className="text-[#334155]">PDF 저장</b>을 누르면 체크한 서류가 1개의 PDF로 만들어집니다. PC는 파일로 저장하고, 모바일은
        모바일팩스·파일 앱으로 바로 넘깁니다. 공식 양식이 등록된 보험사는 고객 정보로 자동 채움한 청구서를 맨 앞장에 함께 넣습니다(원치 않으면
        체크를 풀면 됩니다). 등록된 팩스번호를 복사해 무료 모바일팩스에 붙여넣으세요. PDF는 이 기기에서 바로 만들며 서버로 보내지
        않습니다(요금 없음).
      </p>

      <div className="mb-3 space-y-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-[12px] font-bold text-[#0e1e3a]">
            <input
              type="checkbox"
              checked={consentChecks}
              onChange={(e) => setClaimConsentChecked(e.target.checked)}
              className="h-4 w-4 accent-[#2272eb]"
            />
            하단 동의서 ‘동의함 □’ 일괄 V체크
          </label>
          <span className="text-[11px] text-[#64748b]">주민번호 뒷자리·서명은 기기에 저장하지 않습니다(새로고침 시 초기화)</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <span className="mb-1 block text-[12px] font-bold text-[#475569]">주민등록번호 뒷자리 (7자리, 선택)</span>
            <input
              inputMode="numeric"
              autoComplete="off"
              maxLength={7}
              value={rrnBack}
              onChange={(e) => setClaimRrnBack(e.target.value)}
              placeholder="예) 1234567"
              className="w-full rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1.5 text-[13px] text-[#0e1e3a] outline-none focus:border-[#2272eb]"
            />
            <p className="mt-1 text-[11px] leading-4 text-[#64748b]">
              고객 생년월일(또는 고객 주민번호 앞 6자리)이 있으면 청구서 주민번호 칸에 함께 들어갑니다.
            </p>
          </div>
          <div>
            <span className="mb-1 block text-[12px] font-bold text-[#475569]">서명 — 마우스·손가락으로 이름 쓰기 (선택)</span>
            <SignaturePad
              value={signatureDataUrl}
              onChange={setClaimSignatureDataUrl}
              width={300}
              height={90}
              hint="본인(서명권자)이 직접 서명한 이미지가 청구서 서명란에 들어갑니다 · 새로고침 시 초기화"
            />
          </div>
        </div>
      </div>

      {/* 담보별 청구 보험사 추천 — 보험사별 PDF 한 번에 저장 · 청구 완료 체크리스트 */}
      {recommendations.length > 0 ? (
        <ClaimRecommendationCard
          recommendations={recommendations}
          isInsurerSelected={isRecInsurerSelected}
          onToggleInsurer={toggleRecInsurer}
          onToggleAll={toggleAllRecInsurers}
          exportCount={exportReadyTargets.length}
          onSaveAll={() => void onSaveAllPdfs()}
          batchBusy={batchBusy}
          batchProgress={batchProgress}
          batchResult={batchResult}
          claimDone={claimDone}
          onToggleClaimDone={(key) => setClaimDone((prev) => ({ ...prev, [key]: !prev[key] }))}
        />
      ) : null}

      {noCompanies ? (
        <div className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3 text-[12px] text-[#475569]">
          분석에서 청구 대상 보험사를 찾지 못했습니다. 증권을 함께 올리면 회사별 자동 배정이 정확해집니다.
        </div>
      ) : (
        <div className="space-y-2.5">
          {plan.perCompany.map((c) => {
            const on = Boolean(selected[c.insurer])
            const fax = findInsurerFax(faxByInsurer, c.insurer)
            const faxNote = fax ? undefined : noFixedFaxNote(c.insurer)
            const disabled = PAID_FAX_UI_ENABLED && !on && selectedCount >= MAX_TARGETS
            const pickedIdxs = [...(fileSel[c.insurer] ?? new Set<number>())]
            const pickedCount = pickedIdxs.length
            const pickedPages = pickedIdxs.reduce((n, i) => n + (filePages[i] ?? 1), 0)
            const expState = exportStates[c.insurer]
            // 공식 양식이 등록된 보험사 — 자동 채움 청구서를 맨 앞장에 넣을지(기본 ON)
            const claimForm = findClaimForm(claimForms, c.insurer)
            const formValues = claimForm ? buildClaimFormValues({ customer, draft: claimDraft, insurer: c.insurer, docs: result.docs, rrnBack }) : null
            const canFillForm = Boolean(claimForm && formValues?.insuredName?.trim())
            const formOn = canFillForm && (formInclude[c.insurer] ?? true)
            const formLabels = claimForm && canFillForm && formValues ? filledClaimFieldLabels(claimForm, formValues, claimFillOpts) : []
            const exportReady = pickedCount > 0 || formOn
            return (
              <div
                key={c.insurer}
                className={[
                  'rounded-xl border p-3 transition',
                  on ? 'border-[#2272eb] bg-[#faf6ec]' : 'border-[#e2e8f0] bg-[#f8fafc]'
                ].join(' ')}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className={['flex items-center gap-2', disabled ? 'opacity-40' : 'cursor-pointer'].join(' ')}>
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={disabled}
                      onChange={() => toggleCompany(c.insurer)}
                      className="h-4 w-4 accent-[#2272eb]"
                    />
                    <Building2 className="h-4 w-4 text-[#64748b]" />
                    <span className="text-[13px] font-bold text-[#0e1e3a]">{c.insurer}</span>
                  </label>
                  {fax ? (
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-md bg-[#f1f5f9] px-2 py-0.5 text-[11px] font-bold text-[#334155]">
                        FAX {fax.fax}
                      </span>
                      <button
                        type="button"
                        onClick={() => onCopyFax(c.insurer, fax.fax)}
                        className={[
                          'inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-bold transition',
                          copyStates[c.insurer] === 'ok'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                            : 'border-[#e2e8f0] bg-white text-[#334155] hover:border-[#2272eb]'
                        ].join(' ')}
                      >
                        {copyStates[c.insurer] === 'ok' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copyStates[c.insurer] === 'ok' ? '복사됨' : '번호 복사'}
                      </button>
                      {copyStates[c.insurer] === 'fail' ? (
                        <span className="text-[10px] font-bold text-rose-600">복사 실패</span>
                      ) : null}
                    </div>
                  ) : faxNote ? (
                    <span
                      className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-800"
                      title={faxNote}
                    >
                      {faxNote}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-600">
                      <AlertTriangle className="h-3 w-3" /> 팩스번호 미등록
                    </span>
                  )}
                </div>

                {on ? (
                  <div className="mt-2 pl-6">
                    <div className="flex flex-wrap gap-1.5">
                      {plan.faxableIndexes.length === 0 ? (
                        <span className="text-[11px] text-[#64748b]">보낼 수 있는 서류가 없습니다 (증권·약관은 제외).</span>
                      ) : (
                        plan.faxableIndexes.map((i) => {
                          const picked = (fileSel[c.insurer] ?? new Set()).has(i)
                          return (
                            <button
                              key={i}
                              type="button"
                              onClick={() => toggleFile(c.insurer, i)}
                              className={[
                                'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition',
                                picked
                                  ? 'border-[#2272eb] bg-[#2272eb] text-white'
                                  : 'border-[#e2e8f0] bg-white text-[#475569]'
                              ].join(' ')}
                            >
                              <FileText className="h-3 w-3" />
                              {plan.fileDocTypes[i]} · {truncate(fileNames[i], 14)}
                            </button>
                          )
                        })
                      )}
                    </div>
                    {claimFormsChecked ? (
                      claimForm ? (
                        <label
                          className={[
                            'mt-2 flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] leading-4',
                            formOn
                              ? 'border-[#b3d4ff] bg-[#e8f3ff] text-[#1957c2]'
                              : 'border-[#e2e8f0] bg-white text-[#475569]'
                          ].join(' ')}
                        >
                          <input
                            type="checkbox"
                            checked={formOn}
                            disabled={!canFillForm}
                            onChange={(e) => setFormInclude((prev) => ({ ...prev, [c.insurer]: e.target.checked }))}
                            className="mt-0.5 h-3.5 w-3.5 accent-[#2272eb]"
                          />
                          <span>
                            <b className="font-bold">자동 채움 청구서 포함</b>
                            {canFillForm
                              ? ` — ${claimForm.insurer} 공식 양식을 맨 앞장에 넣습니다${formLabels.length ? ` (${formLabels.join('·')})` : ''}`
                              : ' — 고객 이름이 없어 자동으로 채울 수 없습니다'}
                          </span>
                        </label>
                      ) : (
                        <p className="mt-2 text-[10.5px] leading-4 text-[#64748b]">공식 양식이 등록되지 않아 자동 채움 청구서는 넣지 않습니다.</p>
                      )
                    ) : null}
                    {plan.faxableIndexes.length > 0 || formOn ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void onExportPdf(c.insurer)}
                          disabled={exporting !== null || !exportReady}
                          className={[
                            'inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2.5 text-[12px] font-extrabold transition',
                            exporting === null && exportReady
                              ? 'bg-[#2272eb] text-white hover:brightness-125'
                              : 'cursor-not-allowed bg-[#e2e8f0] text-[#64748b]'
                          ].join(' ')}
                        >
                          {exporting === c.insurer ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <FileDown className="h-4 w-4" />
                          )}
                          {exporting === c.insurer
                            ? 'PDF 만드는 중…'
                            : formOn
                              ? pickedCount > 0
                                ? `모바일팩스용 PDF 저장 (청구서 + ${pickedCount}개 서류)`
                                : '모바일팩스용 PDF 저장 (청구서)'
                              : `모바일팩스용 PDF 저장 (${pickedCount}개 서류)`}
                        </button>
                        <span className="text-[11px] text-[#64748b]">
                          {pickedCount > 0 ? `서류 ${pickedCount}개 · 약 ${pickedPages}장` : '첨부 서류 없음'}
                          {formOn ? ' + 자동 채움 청구서 1장' : ''} → PDF 1개 파일
                        </span>
                      </div>
                    ) : null}
                    {plan.faxableIndexes.length > 0 && !exportReady ? (
                      <p className="mt-1.5 text-[11px] text-[#64748b]">PDF로 저장할 서류를 1개 이상 골라주세요.</p>
                    ) : null}
                    {expState ? (
                      <p
                        className={[
                          'mt-1.5 text-[11px] font-semibold',
                          expState.ok ? 'text-[#065f46]' : 'text-rose-600'
                        ].join(' ')}
                      >
                        {expState.ok ? '✓ ' : ''}
                        {expState.text}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}

      {/* 유료 자동팩스(Solapi) — 현재 미연동으로 기본 숨김. 기존 발송·이력 코드는 그대로 유지한다. */}
      {PAID_FAX_UI_ENABLED ? (
        <>
      {/* 상태 결과 */}
      {statuses ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {statuses.map((s, i) => (
            <span
              key={i}
              className={[
                'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold',
                s.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-600'
              ].join(' ')}
            >
              {s.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
              {s.insurer} {s.ok ? '접수됨' : s.error ?? '실패'}
            </span>
          ))}
        </div>
      ) : null}

      {notConfigured ? <NotConfiguredCard /> : null}

      {!noCompanies ? (
        <>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder="접수 메모(선택) — 예: 통원 3회분, 골절 부위 좌측 손목"
            className="mt-3 w-full rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5 text-[12px] leading-5 text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb]"
          />

          {/* 발송 전 용량 사전 검사 */}
          {measuring ? (
            <p className="mt-2 text-[11px] text-[#64748b]">발송 서류 용량 확인 중…</p>
          ) : capacity.overLimit ? (
            <div className="mt-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-[11px] leading-5 text-rose-700">
              <div className="mb-1 flex items-center gap-1.5 text-[12px] font-extrabold">
                <AlertTriangle className="h-3.5 w-3.5" /> 발송 서류 용량이 큽니다 — {formatB64Mb(capacity.totalB64)} / 최대{' '}
                {formatB64Mb(MAX_TOTAL_B64)}
              </div>
              <p>큰 서류를 빼거나, 위 회사별 서류 칩을 눌러 체크를 해제하세요.</p>
              <ul className="mt-1.5 space-y-1">
                {capacity.largest.slice(0, 5).map((item) => (
                  <li
                    key={item.index ?? item.name}
                    className="flex items-center justify-between gap-2 rounded-lg bg-white/80 px-2 py-1"
                  >
                    <span className="truncate">
                      {item.name} · {formatB64Mb(item.b64)}
                      {item.b64 > MAX_TOTAL_B64 / 2 ? ' (큼)' : ''}
                    </span>
                    {typeof item.index === 'number' ? (
                      <button
                        type="button"
                        onClick={() => excludeFileEverywhere(item.index as number)}
                        className="shrink-0 rounded-full border border-rose-300 bg-white px-2 py-0.5 text-[10px] font-bold text-rose-600"
                      >
                        빼기
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : usedIndexes.length > 0 ? (
            <p className="mt-2 text-[11px] text-[#64748b]">
              발송 서류 {usedIndexes.length}개 · 약 {formatB64Mb(capacity.totalB64)} / 최대 {formatB64Mb(MAX_TOTAL_B64)}
              {measuring ? ' · 용량 확인 중…' : ''}
            </p>
          ) : null}
          {measureErrors.length > 0 ? (
            <div className="mt-2 text-[11px] font-medium text-rose-600">{measureErrors[0]}</div>
          ) : null}

          <label className="mt-2 flex items-start gap-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3 text-[12px] leading-5 text-[#334155]">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#2272eb]" />
            <span>
              고객에게 <b className="text-[#0e1e3a]">청구 위임을 확인</b>받았으며, 위 서류를 선택한 보험사에 팩스로 접수하는 데 동의합니다.
              <span className="mt-0.5 block text-[11px] text-[#64748b]">민감 정보가 포함된 서류입니다 — 회사·서류가 맞는지 한 번 더 확인하세요.</span>
            </span>
          </label>

          <button
            type="button"
            onClick={() => void onSend()}
            disabled={!canSend}
            className={[
              'mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-[13px] font-extrabold transition',
              canSend ? 'bg-[#2272eb] text-white hover:brightness-125' : 'cursor-not-allowed bg-[#e2e8f0] text-[#64748b]'
            ].join(' ')}
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
            {sending ? '팩스 접수 중…' : `팩스 동시 접수 (${targets.filter((t) => t.fileIndexes.length > 0).length}개사)`}
          </button>
          {estPages > 0 ? (
            <p className="mt-1.5 text-center text-[11px] font-semibold text-[#475569]">
              이번 발송 약 {estPages}장 · {formatWon(faxCost(estPages))} (내 팩스 사용료로 정산)
            </p>
          ) : null}
          {sendMsg ? <div className="mt-2 text-[12px] font-medium text-rose-600">{sendMsg}</div> : null}
          {warnMsg ? <div className="mt-2 text-[11px] font-medium text-amber-700">{warnMsg}</div> : null}
          {!configured ? (
            <p className="mt-2 text-[11px] text-amber-600">※ 자동청구 스키마가 아직 적용되지 않았습니다(설정 전). 접수는 설정 완료 후 실제 발송됩니다.</p>
          ) : null}
        </>
      ) : null}

      {/* 내 팩스 접수 이력 · 실패 재시도 */}
      <div className="mt-4 rounded-xl border border-[#e2e8f0] bg-white p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-[12px] font-extrabold text-[#0e1e3a]">
            <History className="h-3.5 w-3.5 text-[#1b64da]" /> 내 팩스 접수 이력
          </h4>
          <button
            type="button"
            onClick={refreshHistory}
            disabled={historyLoading}
            className="inline-flex items-center gap-1 rounded-lg border border-[#e2e8f0] bg-white px-2 py-1 text-[10px] font-bold text-[#475569] disabled:opacity-50"
          >
            <RefreshCw className={historyLoading ? 'h-3 w-3 animate-spin' : 'h-3 w-3'} /> 새로고침
          </button>
        </div>
        {!historyConfigured ? (
          <p className="text-[11px] text-amber-600">자동청구 스키마가 적용되면 이력이 표시됩니다.</p>
        ) : historyErr ? (
          <p className="text-[11px] text-rose-600">{historyErr}</p>
        ) : history.length === 0 ? (
          <p className="text-[11px] text-[#64748b]">아직 팩스 접수 이력이 없습니다.</p>
        ) : (
          <div className="space-y-2">
            {history.map((sub) => {
              const hasFailed = sub.targets.some((t) => t.status === 'failed')
              const createdMs = new Date(sub.createdAt).getTime()
              const staleQueued =
                Number.isFinite(createdMs) &&
                Date.now() - createdMs > 2 * 60 * 1000 &&
                sub.targets.some((t) => t.status === 'queued' || t.status === 'sending')
              const canRetry = hasFailed || staleQueued
              const retrying = retryingId === sub.id
              return (
                <div key={sub.id} className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 text-[12px] font-bold text-[#0e1e3a]">
                      <span className="truncate">{sub.customerName || '고객 미지정'}</span>
                      <span className="ml-1.5 text-[10px] font-medium text-[#64748b]">{formatHistoryDate(sub.createdAt)}</span>
                    </div>
                    {canRetry ? (
                      <button
                        type="button"
                        onClick={() => void onRetry(sub.id)}
                        disabled={retrying || retryingId !== null}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#2272eb] px-2 py-1 text-[10px] font-bold text-white disabled:opacity-50"
                      >
                        {retrying ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                        {retrying ? '재시도 중…' : '재시도'}
                      </button>
                    ) : null}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {sub.targets.length === 0 ? (
                      <span className="text-[10px] text-[#64748b]">접수 대상 정보 없음</span>
                    ) : (
                      sub.targets.map((t) => (
                        <span
                          key={t.id}
                          className={[
                            'inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold',
                            TARGET_STATUS_CLASS[t.status]
                          ].join(' ')}
                        >
                          {t.insurer} · {TARGET_STATUS_LABEL[t.status]}
                          {t.status === 'failed' && t.error ? ` (${t.error})` : ''}
                        </span>
                      ))
                    )}
                  </div>
                  {retryMsgs[sub.id] ? (
                    <p className="mt-1 text-[10px] font-medium text-amber-700">{retryMsgs[sub.id]}</p>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </div>
        </>
      ) : (
        <p className="mt-3 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2 text-[11px] leading-5 text-[#64748b]">
          유료 자동팩스는 현재 미연동 · 무료 모바일팩스 이용 — PDF를 저장한 뒤 팩스번호를 복사해 모바일팩스 앱에서 전송하세요.
        </p>
      )}

      {admin ? <InsurerFaxManagerCard list={faxList} onChanged={refreshFax} /> : null}
    </div>
  )
}

function NotConfiguredCard(): JSX.Element {
  return (
    <div className="mt-3 rounded-xl border border-[#fcd34d] bg-amber-50 p-3 text-[12px] leading-5 text-amber-800">
      <div className="mb-1 flex items-center gap-1.5 font-extrabold">
        <AlertTriangle className="h-4 w-4" /> 자동청구(팩스) 설정 전입니다
      </div>
      실제 발송을 위해 필요한 항목: ① 솔라피 팩스 발신번호·API 키 등록, ② 보험사별 청구 팩스번호 입력(아래 관리),
      ③ 자동청구 스키마·엣지 함수 배포. 설정 완료 전까지 접수 내용은 저장되지만 실제 전송은 되지 않습니다.
    </div>
  )
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s
}

function formatHistoryDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  try {
    return d.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  } catch {
    return iso
  }
}

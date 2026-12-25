import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Compass, AlertTriangle, Loader2, FileSearch, UploadCloud, Save, ArrowRight, Check, CheckCircle2 } from 'lucide-react'
import { listVaultPolicies, extractVaultPolicy, type VaultPolicy } from '@renderer/services/claim-finder/policyCoverageService'
import { getSupabaseClient } from '@renderer/services/commercial/supabaseClient'
import { listPendingUploads, extractUpload, readDocsWithAi, type PendingUpload } from '@renderer/services/health-record/healthUploadAiService'
import { listCustomerHealthResults, healthProductLabel, codefServiceTypeOf, type HealthRecordRequest } from '@renderer/services/commercial/healthRecordService'
import { syncAnalyses, type CoverageAnalysis } from '@renderer/services/commercial/coverageAnalysis'
import { listPolicyTerms, type PolicyTerm } from '@renderer/services/insurance-claim/policyTermsService'
import { listBAAnalyses, type SavedBAAnalysis } from '@renderer/services/commercial/beforeAfterCoverageService'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { getHubCustomer, setHubCustomer, subscribeHubCustomer } from '@renderer/services/insurance-hub/insuranceHubStore'
import {
  applyClaimFinderSelectionToWorkspace,
  representativeClaimTreatment,
  requestClaimFormTab
} from '@renderer/services/insurance-claim/claimWorkspaceStore'
import type { CustomerRecord } from '@shared/commercial/models'
import {
  analyzeClaims,
  sumConfirmedAmounts,
  STATUS_LABEL,
  CLAIM_RULES_VERSION,
  type ClaimCandidate,
  type ClaimHistoryEntry,
  type ClaimStatus,
  type Contract,
  type TreatmentEvent,
  type Verification
} from '@renderer/services/claim-finder/claimRules'
import {
  isConditionVerified,
  setConditionVerification,
  setConditionNote,
  claimHistoryChoiceOf,
  setClaimHistoryChoice,
  CLAIM_HISTORY_OPTIONS,
  applyEvidence,
  setEvidence,
  type ClaimHistoryChoice,
  type EvidenceMap
} from '@renderer/services/claim-finder/verification'
import { healthClaimStore, type ClaimChecks } from '@renderer/services/health-record/claimStateStore'
import {
  treatmentsFromHealthRecordResult,
  contractsFromCoverageAnalysis,
  contractsFromBAAnalysis,
  contractsFromVaultPolicies,
  attachPolicyTerms,
  splitInsurerNames
} from '@renderer/services/claim-finder/adapters'
import { claimUiReducer, INITIAL_UI_STATE } from '@renderer/services/claim-finder/uiState'
import { ingestFile, INGEST_LIMITS, type IngestResult } from '@renderer/services/claim-finder/ingest'
import { extractPdfPagesForIngest } from '@renderer/services/claim-finder/pdfExtractor'
import { createGenerationGuard } from '@renderer/services/claim-finder/asyncGuard'
import { claimFinderStore, isClaimFinderPersistenceConfigured, type SavedRunSummary } from '@renderer/services/claim-finder/claimFinderStore'
import { validateSavedRun, reviewsToLatestMap } from '@renderer/services/claim-finder/restore'

/**
 * SJ CLAIM FINDER — 보험금 발굴(검토 지원).
 * 심평원 진료기록(JSON) × 보장분석 × 약관을 대조해 "검토 후보"와 "부족 서류"를 보여준다.
 * ★ 지급조건·금액은 결정론 규칙 + 검증된 약관으로만 판단(AI는 추출/후보검색 보조). 금액 미확정은 null(미산정).
 * ★ 이 결과는 "검토 전 후보"이며 "받을 수 있는 보험금"이 아니다. 보험사 지급확정과 별개.
 * ★ 상태 위생: 고객 변경/동의 철회/DEMO 전환 시 이전 결과·검토메모는 reducer(uiState)가 초기화한다.
 * ★ 경쟁 상태: 고객 전환 시 진료기록 로드/업로드 파싱의 늦은 응답은 세대 가드로 폐기한다.
 * ★ 저장: 사용자 세션(JWT)로 supabase 저장 → 서버 RLS 가 소유권·동의·교차접근을 강제. 미구성 시 비활성.
 */

const STATUS_TONE: Record<ClaimStatus, string> = {
  CONFIRMED_CONDITIONS: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  POTENTIAL: 'bg-sky-50 text-sky-700 border-sky-200',
  NEED_DOCUMENTS: 'bg-amber-50 text-amber-700 border-amber-200',
  EXCLUDED: 'bg-[#f1f5f9] text-[#64748b] border-slate-200',
  ALREADY_PAID: 'bg-[#f1f5f9] text-[#64748b] border-slate-200'
}
const STATUS_ORDER: ClaimStatus[] = ['CONFIRMED_CONDITIONS', 'POTENTIAL', 'NEED_DOCUMENTS', 'ALREADY_PAID', 'EXCLUDED']
/** 담보 갈래 한글 표시 — FC가 고객에게 바로 말로 옮길 수 있게(영문 코드 그대로 노출하지 않음). */
const CATEGORY_LABEL: Record<string, string> = {
  surgery: '수술',
  diagnosis: '진단',
  hospitalization_daily: '입원일당',
  actual_loss: '실손',
  other: '기타',
  unknown: '미분류'
}
const ymdDot = (v: string): string => (/^\d{8}$/.test(v) ? `${v.slice(0, 4)}.${v.slice(4, 6)}.${v.slice(6, 8)}` : v)
const wonOrNull = (n: number | null): string => (n == null ? '미산정(null)' : `${n.toLocaleString('ko-KR')}원`)

type DataSource = 'record' | 'upload'
/**
 * 분석 '당시' 입력 스냅샷. 저장은 이 스냅샷으로 하고(라이브 값 사용 금지),
 * 현재 입력이 스냅샷과 달라지면 결과를 무효화한다. gen 은 결과 scope 세대(늦은 저장/리뷰 폐기용).
 */
interface AnalyzedLink {
  gen: number
  kind: 'record' | 'upload' | 'demo'
  customerId: string | null
  customerName: string | null
  analysisId: string
  source: DataSource | null
  healthRecordRequestId?: string | null
  /** CODEF 데모 응답으로 분석했는지 — 데모 결과는 실데이터로 저장 불가. */
  demoSource?: boolean
}

/** 분석에 쓴 입력 스냅샷 — 사람 확인(조건 검증·증빙·청구 이력)이 바뀔 때 같은 입력으로 재계산한다. */
interface AnalysisBase {
  events: TreatmentEvent[]
  contracts: Contract[]
  warnings: string[]
  demoSource: boolean
}

/** 고객 목록에 없는 이름으로 진행할 때 쓰는 빈 고객 ID (서버 어느 고객과도 맞지 않는다) */
const MANUAL_CUSTOMER_ID = '00000000-0000-0000-0000-000000000000'

export default function ClaimFinderPage(): JSX.Element {
  const { navigate } = useNavigation()
  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const [customer, setCustomer] = useState<CustomerRecord | null>(getHubCustomer())
  // 고객 목록에 없는 사람도 이름만 적고 진행 (2026-12-23 대표 지시).
  // 빈 UUID 를 쓰므로 서버의 다른 고객 자료와 섞이지 않고, 이름으로 찾은 진료기록만 확인 후 쓴다. 저장은 안 한다.
  const [manualInput, setManualInput] = useState('')
  const isManual = customer?.id === MANUAL_CUSTOMER_ID

  const [records, setRecords] = useState<HealthRecordRequest[]>([])
  const [recordId, setRecordId] = useState<string>('')
  // FC가 올린 건강자료 중 아직 AI로 안 읽은 것 → [AI로 읽어 넣기]
  const [pending, setPending] = useState<PendingUpload[]>([])
  const [extracting, setExtracting] = useState<string | null>(null)
  const [extractMsg, setExtractMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // 이름으로 찾은(고객 미연결) 진료기록 — 이 고객 것임을 확인하면 분석 때 고객에 연결한다
  const [nameRecordConfirmed, setNameRecordConfirmed] = useState(false)
  // 증권 보관함 → 가입 담보 출처
  const [vault, setVault] = useState<VaultPolicy[]>([])
  const [useVault, setUseVault] = useState(true)
  const [vaultBusy, setVaultBusy] = useState<string | null>(null)
  const [vaultMsg, setVaultMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [analyses, setAnalyses] = useState<CoverageAnalysis[]>([])
  const [analysisId, setAnalysisId] = useState<string>('')
  // 보장분석표(이전→이후) 화면이 고객에 저장한 "기존 보험" 본 — 직접 정리와 함께 가입 담보로 선택할 수 있다.
  // 드롭다운 값은 `ba:<id>` 로 구분한다(저장 이력의 coverageAnalysisRef 에도 그대로 들어간다).
  const [baAnalyses, setBaAnalyses] = useState<SavedBAAnalysis[]>([])
  const [analysisConfirmed, setAnalysisConfirmed] = useState(false) // 보장분석은 안정 고객ID 없음 → 수동 확인
  const [terms, setTerms] = useState<PolicyTerm[]>([])

  const [source, setSource] = useState<DataSource>('record')
  // 업로드(원본 점검) 상태 — 고객/동의 scope. 늦은 파싱 응답은 세대 가드로 폐기.
  const [ingestBusy, setIngestBusy] = useState(false)
  const [ingestResult, setIngestResult] = useState<IngestResult | null>(null)
  const [ingestConfirmed, setIngestConfirmed] = useState(false) // 업로드가 현재 고객의 자료임을 수동 확인
  const [aiReading, setAiReading] = useState<string | null>(null) // 스캔 서류 AI 판독 진행 표시

  const [ui, dispatch] = useReducer(claimUiReducer, { ...INITIAL_UI_STATE, customerId: customer?.id ?? null })
  const { consent, result, review, filter, notice, error, savedRunId } = ui

  const [busy, setBusy] = useState<string | null>(null)
  const [saveBusy, setSaveBusy] = useState(false)
  const [reviewBusy, setReviewBusy] = useState<string | null>(null)
  const [link, setLink] = useState<AnalyzedLink | null>(null)
  const persistenceConfigured = isClaimFinderPersistenceConfigured()

  // 사람 확인(조건 검증·증빙·청구 이력) — 화면에서 후보별로 체크한 값을 엔진 입력으로 전달한다.
  const [analysisBase, setAnalysisBase] = useState<AnalysisBase | null>(null)
  const [verifications, setVerifications] = useState<Verification[]>([])
  const [histories, setHistories] = useState<ClaimHistoryEntry[]>([])
  const [evidence, setEvidenceState] = useState<EvidenceMap>({})
  const [claimStates, setClaimStates] = useState<ClaimChecks | null>(null)

  // 저장된 분석 이력(요약 목록) + 로딩/불러오기 상태.
  const [savedRuns, setSavedRuns] = useState<SavedRunSummary[]>([])
  const [listBusy, setListBusy] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [loadBusyId, setLoadBusyId] = useState<string | null>(null)

  const recordsGuard = useRef(createGenerationGuard())
  const ingestGuard = useRef(createGenerationGuard())
  const resultGuard = useRef(createGenerationGuard()) // 결과 scope — 늦은 저장/리뷰 완료 폐기용
  const listGuard = useRef(createGenerationGuard()) // 저장 이력 목록 — 늦은 응답 폐기용

  // 사람 확인(조건 검증·증빙·청구 이력) 상태 초기화.
  const resetManualChecks = (): void => {
    setAnalysisBase(null)
    setVerifications([])
    setHistories([])
    setEvidenceState({})
  }
  // 업로드 상태 초기화 + 진행 중 파싱 폐기 + busy 해제(멈춤 방지).
  const resetIngest = (): void => {
    ingestGuard.current.invalidate()
    setIngestResult(null)
    setIngestConfirmed(false)
    setIngestBusy(false)
  }
  // 저장/검토 진행 플래그 해제. 결과 scope 가 바뀔 때마다 호출해 새 scope 에서 즉시 버튼이 살아나게 한다.
  // (이전 in-flight 작업의 finally 는 isCurrent(gen) 일 때만 busy 를 만지므로 새 scope 를 덮어쓰지 않는다.)
  const resetBusy = (): void => {
    setSaveBusy(false)
    setReviewBusy(null)
  }
  // 결과 scope 를 떠난다: 세대 무효화 + 링크/진행상태 비움(스테일 완료 폐기). 결과 비움은 선택.
  const leaveResultScope = (clearResult: boolean): void => {
    resultGuard.current.invalidate()
    setLink(null)
    resetManualChecks()
    resetBusy()
    if (clearResult) dispatch({ type: 'CLEAR_RESULT' })
  }
  // 결과가 입력과 불일치하게 되면 결과·검토·저장상태 무효화(스테일 완료도 폐기).
  const invalidateResult = (): void => leaveResultScope(true)
  // 동의 토글: 해제 시 결과·검토·업로드·진행상태를 모두 비우고 스테일 완료 폐기.
  const onConsent = (v: boolean): void => {
    if (!v) {
      leaveResultScope(false) // 결과는 reducer(SET_CONSENT)가 비움 — 여기선 scope/busy 만 정리
      resetIngest()
    }
    dispatch({ type: 'SET_CONSENT', consent: v })
  }

  // 저장된 분석 이력 새로고침(RLS 로 본인/관리자·유효 run 만 반환). 늦은 응답은 세대 가드로 폐기.
  const refreshSavedRuns = (): void => {
    if (!persistenceConfigured) return
    setListError(null)
    setListBusy(true)
    const gen = listGuard.current.next()
    void (async () => {
      const r = await claimFinderStore.listVisibleRuns()
      if (!listGuard.current.isCurrent(gen)) return // 그 사이 고객 전환/재조회 → 폐기
      if (r.ok) setSavedRuns(r.data ?? [])
      else if (!r.disabled) setListError(r.error ?? '목록을 불러오지 못했습니다.')
      setListBusy(false)
    })()
  }

  // 저장된 run 불러오기: 결과·검토 복원(규칙버전/shape 검증, 최신 검토값). 로드 후 중복 저장 방지(savedRunId).
  const loadRun = (summary: SavedRunSummary): void => {
    const gen = resultGuard.current.next() // 새 결과 scope — 늦은 완료 폐기
    resetBusy()
    setLoadBusyId(summary.id)
    dispatch({ type: 'SET_ERROR', error: null })
    void (async () => {
      const runRes = await claimFinderStore.getRun(summary.id)
      const revRes = await claimFinderStore.listReviews(summary.id)
      if (!resultGuard.current.isCurrent(gen)) return // 로드 중 고객 전환/재분석 → 폐기
      setLoadBusyId((cur) => (cur === summary.id ? null : cur))
      if (!runRes.ok || !runRes.data) {
        dispatch({ type: 'SET_ERROR', error: runRes.error ?? '저장된 분석을 찾을 수 없습니다(RLS 로 숨겨졌거나 삭제됨).' })
        return
      }
      const run = runRes.data
      if (run.isDemo) {
        // 운영 UI 는 DEMO(합성) 실행을 노출/불러오지 않는다(로드 가드).
        dispatch({ type: 'SET_ERROR', error: 'DEMO(합성) 분석은 운영 화면에서 불러올 수 없습니다.' })
        return
      }
      const v = validateSavedRun(run, CLAIM_RULES_VERSION)
      if (!v.ok || !v.result) {
        dispatch({ type: 'SET_ERROR', error: '저장된 결과를 복원할 수 없습니다: ' + v.errors.join(' ') })
        return
      }
      if (v.warnings.length) v.result.warnings = [...v.warnings, ...v.result.warnings]
      const reviewMap = revRes.ok ? reviewsToLatestMap((revRes.data ?? []) as never[]) : {}
      resetManualChecks() // 저장된 run 은 저장 시점 결과 고정 — 사람 확인 입력 새로 시작
      // 로드된 run 은 이미 저장됨 → link 설정(savable 표시는 '저장됨' 비활성). 입력 스냅샷도 run 기준.
      setLink({
        gen,
        kind: 'record',
        customerId: run.customerId,
        customerName: run.customerName,
        analysisId: run.coverageAnalysisRef ?? '',
        source: null,
        healthRecordRequestId: run.healthRecordRequestId
      })
      dispatch({
        type: 'LOADED_RUN',
        result: v.result,
        review: reviewMap,
        isDemo: false, // 운영 UI 는 DEMO 미노출(위 가드로 demo run 은 로드되지 않음)
        runId: run.id,
        notice: `저장된 분석 불러옴 (run ${run.id.slice(0, 8)}… · 규칙 ${run.rulesVersion} · ${new Date(run.createdAt).toLocaleString('ko-KR')}).${v.warnings.length ? ' ⚠️ 규칙 버전 차이 — 경고 참고.' : ''}`
      })
    })()
  }

  useEffect(() => {
    void (async () => {
      // 내 담당 고객만 — 전체를 볼 수 있는 계정(대표·총무)에서도 다른 직원의 고객이 검색칸에 섞이지 않게 한다.
      const c = await listCustomers({ mineOnly: true })
      if (c.ok) setCustomers(c.customers)
      setAnalyses(await syncAnalyses())
      const ba = await listBAAnalyses()
      if (ba.ok) setBaAnalyses(ba.items)
      const t = await listPolicyTerms()
      if (t.ok) setTerms(t.items)
      refreshSavedRuns()
    })()
    return subscribeHubCustomer((cu) => setCustomer(cu))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 고객 바뀌면(외부 hub 변경 포함): 결과/검토/동의 초기화 + 즉시 자료 비움 + 늦은 응답 폐기 + 자료 로드.
  useEffect(() => {
    dispatch({ type: 'SELECT_CUSTOMER', customerId: customer?.id ?? null })
    // 즉시 초기화(이전 고객 자료가 잠깐이라도 남지 않도록).
    setRecords([])
    setRecordId('')
    setPending([])
    setExtractMsg(null)
    setNameRecordConfirmed(false)
    setVault([])
    setVaultMsg(null)
    setAnalysisId('')
    setAnalysisConfirmed(false)
    setIngestResult(null)
    setIngestConfirmed(false)
    setIngestBusy(false) // 전환 중 진행 스피너 멈춤 방지
    setLink(null)
    resetManualChecks()
    setClaimStates(null)
    resetBusy() // 저장/검토 진행 플래그 해제 — 새 고객 결과의 버튼이 영구 비활성화되지 않도록
    ingestGuard.current.invalidate() // 진행 중 파싱 폐기
    resultGuard.current.invalidate() // 진행 중 저장/리뷰 완료 폐기
    const gen = recordsGuard.current.next()
    if (!customer) return
    void (async () => {
      // 고객에 연결된 조회 결과 + 예전에 이름만으로 조회한 같은 이름의 결과까지
      const r = await listCustomerHealthResults(customer)
      if (!recordsGuard.current.isCurrent(gen)) return // 그 사이 고객이 또 바뀜 → 폐기
      if (r.ok) {
        const items = r.items.filter((x) => x.status === 'completed' && x.result)
        setRecords(items)
        // 하나뿐이면 바로 골라 둔다 (FC가 드롭다운을 찾지 않아도 되게)
        if (items.length === 1) setRecordId(items[0].id)
      }
      const pend = await listPendingUploads(customer)
      if (recordsGuard.current.isCurrent(gen)) setPending(pend)
      const pol = await listVaultPolicies(customer.id)
      if (recordsGuard.current.isCurrent(gen)) setVault(pol)
      const ba = await listBAAnalyses()
      if (recordsGuard.current.isCurrent(gen) && ba.ok) setBaAnalyses(ba.items)
    })()
    refreshSavedRuns() // 저장 이력도 현재 고객 기준으로 갱신
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer])

  // 선택한 진료기록의 수기 청구 표시(claim_states) — 참고 표시용(사건별 자동 반영 안 함).
  useEffect(() => {
    setClaimStates(null)
    if (source !== 'record' || !recordId) return
    let alive = true
    void (async () => {
      try {
        const r = await healthClaimStore.load(recordId)
        if (alive && r.ok && r.states) setClaimStates(r.states)
      } catch {
        /* RPC 미적용·권한 없음 → 참고 표시 생략(분석은 계속 가능) */
      }
    })()
    return () => {
      alive = false
    }
  }, [recordId, source, customer?.id])

  const readUpload = async (u: PendingUpload): Promise<void> => {
    if (!customer || extracting) return
    const gen = recordsGuard.current.current()
    setExtracting(u.id)
    setExtractMsg(null)
    const r = await extractUpload(u)
    setExtracting(null)
    if (!recordsGuard.current.isCurrent(gen)) return // 그 사이 고객이 바뀜
    if (!r.ok) {
      setExtractMsg({ ok: false, text: r.error ?? 'AI 판독에 실패했습니다.' })
      return
    }
    setExtractMsg({ ok: true, text: `진료 ${r.rows}건을 읽었습니다. 아래 목록에서 선택돼 있어요 — 내용을 확인한 뒤 분석하세요.` })
    const list = await listCustomerHealthResults(customer)
    if (!recordsGuard.current.isCurrent(gen)) return
    if (list.ok) setRecords(list.items.filter((x) => x.status === 'completed' && x.result))
    setPending((p) => p.filter((x) => x.id !== u.id))
    setRecordId(u.id)
    invalidateResult()
  }

  const readVaultPolicy = async (p: VaultPolicy): Promise<void> => {
    if (!customer || vaultBusy) return
    const gen = recordsGuard.current.current()
    setVaultBusy(p.id)
    setVaultMsg(null)
    const r = await extractVaultPolicy(p)
    setVaultBusy(null)
    if (!recordsGuard.current.isCurrent(gen)) return
    if (!r.ok || !r.extracted) {
      setVaultMsg({ ok: false, text: r.error ?? '담보 판독에 실패했습니다.' })
      return
    }
    setVault((list) => list.map((x) => (x.id === p.id ? { ...x, extracted: r.extracted ?? null } : x)))
    setVaultMsg({ ok: true, text: `담보 ${r.extracted.coverages.length}개를 읽어 저장했습니다.` })
    invalidateResult()
  }

  const applyManualName = (): void => {
    const name = manualInput.trim()
    if (!name) return
    setCustomer({ id: MANUAL_CUSTOMER_ID, name, ownerStaffId: '', ownerStaffName: '', status: 'prospect', tags: [], attachments: [], registeredInsurers: [], createdAt: '', updatedAt: '' } as unknown as CustomerRecord)
    setManualInput('')
  }

  const selectCustomer = (id: string): void => {
    const c = customers.find((x) => x.id === id) ?? null
    setCustomer(c)
    setHubCustomer(c)
  }

  // 보장분석 후보: 안정 고객ID가 없으므로 이름 일치로 '좁히기'만 하고, 사용 전 수동 확인을 요구한다.
  const custAnalyses = useMemo(
    () => (customer ? analyses.filter((a) => !a.customerName || a.customerName === customer.name) : analyses),
    [analyses, customer]
  )
  // 보장분석표 저장본 후보 — 고객ID가 있으면 그 ID 로, 없으면(무명 저장본) 전체 또는 이름이 같을 때만.
  const custBaAnalyses = useMemo(
    () =>
      customer
        ? baAnalyses.filter((a) => (a.customerId ? a.customerId === customer.id : !a.customerName || a.customerName === customer.name))
        : baAnalyses,
    [baAnalyses, customer]
  )

  const onIngestFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    // ★ 새 선택은 먼저 이전 파싱 세대를 무효화(과대파일 경로 포함) → 늦은 이전 응답이 덮어쓰지 못함.
    const gen = ingestGuard.current.next()
    setIngestResult(null)
    setIngestConfirmed(false)
    setIngestBusy(false)
    // 결과가 업로드 입력에 의존했다면(업로드 소스) 새 파일로 결과 무효화.
    if (source === 'upload') invalidateResult()
    // 파싱 전 크기 제한(과대 업로드 즉시 차단).
    if (file.size > INGEST_LIMITS.maxBytes) {
      setIngestResult({ ok: false, fileName: file.name, bytes: file.size, warnings: [], errors: [`파일이 너무 큽니다(${file.size.toLocaleString('ko-KR')}B > 최대 ${INGEST_LIMITS.maxBytes.toLocaleString('ko-KR')}B).`] })
      return
    }
    setIngestBusy(true)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const r = await ingestFile({ name: file.name, declaredType: file.type, bytes }, { extractPdfPages: extractPdfPagesForIngest })
      if (!ingestGuard.current.isCurrent(gen)) return // 고객 전환/새 업로드로 무효 → 폐기
      setIngestResult(r)
    } catch {
      if (!ingestGuard.current.isCurrent(gen)) return
      setIngestResult({ ok: false, fileName: file.name, bytes: file.size, warnings: [], errors: ['파일을 읽는 중 오류가 발생했습니다.'] })
    } finally {
      if (ingestGuard.current.isCurrent(gen)) setIngestBusy(false)
    }
  }

  /**
   * 스캔한 청구서류·진료서류(PDF·사진)를 AI로 읽어 진료 건으로 만든다 (2026-12-23 대표 지시).
   * 글자가 없는 스캔 PDF는 원본 점검으로는 읽을 수 없어, 건강자료 판독(health-upload-extract)을 쓴다.
   * 결과는 저장하지 않고 이번 분석에만 쓴다 — 현재 고객의 서류인지 확인 체크는 그대로 필요.
   */
  const onAiFiles = async (list: FileList | null): Promise<void> => {
    const picked = Array.from(list ?? []).filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name) || f.type.startsWith('image/'))
    if (picked.length === 0 || aiReading) return
    const gen = ingestGuard.current.next()
    setIngestResult(null)
    setIngestConfirmed(false)
    invalidateResult()
    setAiReading('AI가 서류를 읽는 중…')
    const bytes = picked.reduce((s, f) => s + f.size, 0)
    const fileName = picked.length === 1 ? picked[0].name : `${picked[0].name} 외 ${picked.length - 1}개`
    try {
      const r = await readDocsWithAi(
        picked.map((f) => ({ name: f.name, blob: f, mediaType: f.type || (/\.pdf$/i.test(f.name) ? 'application/pdf' : 'image/jpeg') })),
        (done, total) => {
          if (ingestGuard.current.isCurrent(gen)) setAiReading(total > 1 ? `AI가 서류를 읽는 중… (${done}/${total})` : 'AI가 서류를 읽는 중…')
        }
      )
      if (!ingestGuard.current.isCurrent(gen)) return
      if (!r.ok || !r.result) {
        setIngestResult({ ok: false, fileName, bytes, warnings: [], errors: [r.error ?? 'AI 판독에 실패했습니다.'] })
        return
      }
      const t = treatmentsFromHealthRecordResult(r.result)
      setIngestResult({
        ok: t.events.length > 0,
        kind: 'health_record_json',
        fileName: `AI 판독 · ${fileName}`,
        bytes,
        events: t.events,
        warnings: ['AI가 스캔 서류에서 읽은 진료 건입니다 — 날짜·병명이 맞는지 원본과 한 번 확인해 주세요.', ...t.warnings],
        errors: t.events.length ? [] : ['서류에서 날짜가 있는 진료 건을 찾지 못했습니다.']
      })
    } catch {
      if (ingestGuard.current.isCurrent(gen)) setIngestResult({ ok: false, fileName, bytes, warnings: [], errors: ['서류를 읽는 중 오류가 발생했습니다.'] })
    } finally {
      if (ingestGuard.current.isCurrent(gen)) setAiReading(null)
    }
  }

  // 사람 확인(조건 검증·증빙·청구 이력)을 반영해 같은 입력으로 결과를 다시 계산한다.
  const recomputeWithChecks = (next: { verifications?: Verification[]; histories?: ClaimHistoryEntry[]; evidence?: EvidenceMap }): void => {
    const base = analysisBase
    if (!base) return
    const nextV = next.verifications ?? verifications
    const nextH = next.histories ?? histories
    const nextE = next.evidence ?? evidence
    const res = analyzeClaims({
      treatments: applyEvidence(base.events, nextE),
      contracts: base.contracts,
      claimHistory: nextH,
      verifications: nextV,
      demo: false
    })
    res.warnings.push(...base.warnings)
    dispatch({ type: 'UPDATE_RESULT', result: res, notice: '사람 확인(조건 검증·증빙·청구 이력) 반영 — 결과를 다시 계산했습니다. 저장 전 변경입니다.' })
  }

  const onAnalyze = async (): Promise<void> => {
    if (!customer) return dispatch({ type: 'SET_ERROR', error: '먼저 고객을 선택하세요.' })
    if (!consent) return dispatch({ type: 'SET_ERROR', error: '고객 동의 확인이 필요합니다(동의 없이는 분석할 수 없습니다).' })

    let events: TreatmentEvent[]
    let analyzedLink: AnalyzedLink
    const warnings: string[] = []

    const snap = { gen: 0, customerId: customer.id, customerName: customer.name, analysisId, source }
    if (source === 'record') {
      const rec = records.find((r) => r.id === recordId)
      if (!rec?.result) return dispatch({ type: 'SET_ERROR', error: '연결할 진료기록(완료된 건강기록 조회)을 선택하세요.' })
      // ★ 경쟁 상태 방어: 레코드 고객이 현재 고객과 **정확히 일치**해야 함(값 없음도 차단 — fail-closed).
      const byName = (rec as { byName?: boolean }).byName === true && !rec.customerId
      if (byName) {
        if (!nameRecordConfirmed) {
          return dispatch({ type: 'SET_ERROR', error: '이름으로 찾은 진료기록입니다 — 현재 고객의 것임을 확인(체크)해야 분석할 수 있습니다.' })
        }
        // 확인했으면 이 기록을 고객에 연결(다음부터는 확인 없이 바로 사용)
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const db = getSupabaseClient() as any
        // 목록에 없는 이름으로 진행할 때는 서버의 진료기록을 고객에 묶지 않는다(이번 분석에만 쓴다)
        if (!isManual) {
          const { error: linkErr } = (await db?.from('health_record_requests').update({ customer_id: customer.id }).eq('id', rec.id)) ?? { error: true }
          if (linkErr) return dispatch({ type: 'SET_ERROR', error: '진료기록을 고객에 연결하지 못했습니다(권한 확인).' })
          rec.customerId = customer.id
          ;(rec as { byName?: boolean }).byName = false
        }
      }
      if (!isManual && rec.customerId !== customer.id) {
        return dispatch({ type: 'SET_ERROR', error: '선택한 진료기록이 현재 고객과 정확히 일치하지 않습니다(고객 식별자 누락/불일치 — 고객을 다시 확인하세요).' })
      }
      const t = treatmentsFromHealthRecordResult(rec.result, { requestId: rec.id })
      events = t.events
      warnings.push(...t.warnings)
      // CODEF 데모 응답은 실데이터로 저장할 수 없다(UI 배지 + 저장 차단).
      analyzedLink = { ...snap, kind: 'record', healthRecordRequestId: rec.id, demoSource: codefServiceTypeOf(rec) === 'demo' }
    } else {
      if (!ingestResult?.ok || ingestResult.kind !== 'health_record_json' || !ingestResult.events?.length) {
        return dispatch({ type: 'SET_ERROR', error: '업로드한 진료 JSON 이 유효하지 않습니다(원본 점검에서 먼저 확인하세요).' })
      }
      if (!ingestConfirmed) {
        return dispatch({ type: 'SET_ERROR', error: '업로드 자료가 현재 고객의 것임을 수동으로 확인(체크)해야 분석할 수 있습니다.' })
      }
      events = ingestResult.events
      analyzedLink = { ...snap, kind: 'upload', healthRecordRequestId: null, demoSource: false } // 동의 앵커 없음 → 저장 불가(검토용)
    }

    // 보장분석은 안정 고객ID가 없어 자동 연결하지 않는다 — 선택 시 수동 확인 필수.
    const baSel = analysisId.startsWith('ba:') ? custBaAnalyses.find((b) => `ba:${b.id}` === analysisId) ?? null : null
    const ca = !baSel && analysisId ? custAnalyses.find((a) => a.id === analysisId) ?? null : null
    if (analysisId && !analysisConfirmed) {
      return dispatch({ type: 'SET_ERROR', error: '선택한 보장분석이 현재 고객의 것인지 수동 확인(체크)이 필요합니다(동명이인·무명 자료 혼입 방지).' })
    }

    setBusy('대조·분석 중…')
    try {
      // 가입 담보 = 증권 보관함(판독 저장분) + 선택한 보장분석(직접 정리 또는 보장분석표 저장본)
      const fromVault = useVault ? contractsFromVaultPolicies(vault) : { contracts: [], warnings: [] }
      warnings.push(...fromVault.warnings)
      const base = baSel
        ? contractsFromBAAnalysis(baSel)
        : ca
          ? contractsFromCoverageAnalysis(ca)
          : { contracts: [], warnings: [] as string[] }
      warnings.push(...base.warnings)
      const allContracts = [...fromVault.contracts, ...base.contracts]
      const withTerms = attachPolicyTerms(allContracts, terms)
      warnings.push(...withTerms.warnings)

      // 새 분석 → 사람 확인 입력 초기화 후, 스냅샷 저장(이후 체크 때 이 입력으로 재계산).
      resetManualChecks()
      setAnalysisBase({ events, contracts: withTerms.contracts, warnings: [...warnings], demoSource: analyzedLink.demoSource === true })

      const res = analyzeClaims({ treatments: events, contracts: withTerms.contracts, claimHistory: [], verifications: [], demo: false })
      res.warnings.push(...warnings)
      resetBusy() // 새 결과 scope 진입 — 이전 작업 플래그 즉시 해제
      setLink({ ...analyzedLink, gen: resultGuard.current.next() }) // 새 결과 scope 세대
      dispatch({
        type: 'ANALYZE_DONE',
        result: res,
        notice: `분석 완료 — 후보 ${res.candidates.length}건 (규칙 ${res.rulesVersion}). ${
          analyzedLink.kind === 'upload' ? '※ 업로드 원본은 서버 동의 앵커가 없어 저장 불가(검토용). ' : ''
        }${
          analyzedLink.demoSource ? '※ CODEF 데모 응답으로 조회된 진료기록입니다 — 실데이터 저장 불가. ' : ''
        }${allContracts.length ? '' : '※ 가입 담보(증권 보관함·보장분석) 미연결 → 대부분 「서류/약관 필요」로 표시됩니다.'}`
      })
    } catch {
      dispatch({ type: 'SET_ERROR', error: '분석 중 오류가 발생했습니다.' })
    } finally {
      setBusy(null)
    }
  }

  // 저장: record(동의 앵커 보유)만 가능. upload·CODEF 데모 응답은 서버 저장 불가. (DEMO 는 운영 UI 에서 제거됨)
  const savable = Boolean(result) && link?.kind === 'record' && !link.demoSource && link.customerId !== MANUAL_CUSTOMER_ID
  const onSave = async (): Promise<void> => {
    if (!result || !link) return
    if (link.customerId === MANUAL_CUSTOMER_ID) {
      return dispatch({ type: 'SET_ERROR', error: '고객 목록에 없는 이름으로 분석한 결과는 저장하지 않습니다. 저장하려면 고객을 먼저 등록해 주세요.' })
    }
    if (link.kind !== 'record') {
      return dispatch({ type: 'SET_ERROR', error: '업로드 원본 분석은 서버에 저장할 수 없습니다(동의 앵커 없음). 저장하려면 건강기록 조회 레코드를 연결해 분석하세요.' })
    }
    if (link.demoSource) {
      return dispatch({ type: 'SET_ERROR', error: 'CODEF 데모 응답으로 분석한 결과는 실데이터로 저장할 수 없습니다. CODEF_SERVICE_TYPE=api 로 실제 조회한 기록으로 다시 분석하세요.' })
    }
    const gen = link.gen // 분석 당시 결과 scope 세대
    setSaveBusy(true)
    dispatch({ type: 'SET_ERROR', error: null })
    try {
      // ★ 저장은 분석 '당시 스냅샷'(link.*)으로 — 라이브 customer/analysisId 사용 금지. (실데이터만)
      const r = await claimFinderStore.saveRun({
        customerId: link.customerId,
        customerName: link.customerName,
        healthRecordRequestId: link.healthRecordRequestId ?? null,
        coverageAnalysisRef: link.analysisId || null,
        rulesVersion: result.rulesVersion,
        isDemo: false,
        consentAt: new Date().toISOString(),
        result: result.candidates,
        warnings: result.warnings
      })
      // ★ 스테일 완료 폐기: 저장 대기 중 고객 전환/재분석/DEMO/동의철회 했으면 새 화면에 반영 금지.
      if (!resultGuard.current.isCurrent(gen)) return
      if (r.ok && r.id) {
        dispatch({ type: 'SAVE_DONE', runId: r.id, notice: `저장 완료(run ${r.id.slice(0, 8)}…). 이제 후보별 검토를 서버에 기록할 수 있습니다.` })
        refreshSavedRuns() // 새 run 이 이력 목록에 보이도록 갱신
      } else {
        dispatch({ type: 'SET_ERROR', error: (r.disabled ? '' : '저장 실패: ') + (r.error ?? '알 수 없는 오류') })
      }
    } finally {
      if (resultGuard.current.isCurrent(gen)) setSaveBusy(false)
    }
  }

  const onSaveReview = async (c: ClaimCandidate): Promise<void> => {
    if (!savedRunId || !link) return
    const gen = link.gen
    const runId = savedRunId
    setReviewBusy(c.id)
    try {
      const rv = review[c.id]
      const r = await claimFinderStore.addReview({ runId, candidateId: c.id, statusOverride: rv?.status ?? c.status, note: rv?.note ?? null })
      // ★ 스테일 완료 폐기: 대기 중 scope 가 바뀌었으면(다른 고객/결과) 반영 금지.
      if (!resultGuard.current.isCurrent(gen)) return
      if (r.ok) dispatch({ type: 'SET_NOTICE', notice: `검토 저장됨(${c.coverageName}).` })
      else dispatch({ type: 'SET_ERROR', error: (r.disabled ? '' : '검토 저장 실패: ') + (r.error ?? '') })
    } finally {
      if (resultGuard.current.isCurrent(gen)) setReviewBusy(null)
    }
  }

  const candidates = result?.candidates ?? []
  const counts = useMemo(() => {
    const m: Record<string, number> = {}
    for (const c of candidates) m[c.status] = (m[c.status] ?? 0) + 1
    return m
  }, [candidates])
  const shown = filter === 'ALL' ? candidates : candidates.filter((c) => c.status === filter)
  const sum = useMemo(() => sumConfirmedAmounts(candidates), [candidates])
  const selectedRecord = records.find((r) => r.id === recordId)
  const selectedRecordDemo = selectedRecord ? codefServiceTypeOf(selectedRecord) === 'demo' : false
  const effectiveEvents = useMemo(() => (analysisBase ? applyEvidence(analysisBase.events, evidence) : []), [analysisBase, evidence])
  const claimStateCounts = useMemo(() => {
    const v = Object.values(claimStates ?? {})
    return { claimed: v.filter((x) => x?.status === 'claimed').length, unclaimed: v.filter((x) => x?.status === 'unclaimed').length }
  }, [claimStates])

  // 저장 이력: 실데이터만, 현재 고객+동의 scope 로 표시(DEMO 는 운영 UI 에서 제외 — 서버 조회에서도 제외됨).
  const customerSaved = useMemo(
    () => (customer && consent ? savedRuns.filter((r) => !r.isDemo && r.customerId === customer.id) : []),
    [savedRuns, customer, consent]
  )

  // 발굴 결과(검토 후보 전체)의 보험사 — 청구비서·③ 청구서로 넘길 회사 목록.
  // 현재 상태 필터(shown)와 무관하게 결과 전체에서 모으고(필터가 '대상 아님'일 때 비지 않게),
  // 보장분석(수기)은 보유 보험사를 "삼성화재, 현대해상" 처럼 합쳐 두기도 해서 쉼표로 나누고,
  // '보험사 미지정' 자리표시는 뺀다(③ 청구서 보험사 칸에 그대로 넣을 수 있게).
  const claimInsurers = Array.from(new Set(candidates.flatMap((c) => splitInsurerNames(c.insurer))))

  /** 고객·보험사·대표 진료 1건을 공용 저장소(claimWorkspaceStore)에 반영한다 — 이어지는 청구비서·③ 청구서가 같은 값으로 시작한다. */
  const bridgeToClaimWorkspace = (): void => {
    const manualCust = customer?.id === MANUAL_CUSTOMER_ID
    const ev = representativeClaimTreatment(candidates, effectiveEvents)
    applyClaimFinderSelectionToWorkspace({
      customer:
        customer && !manualCust
          ? { name: customer.name, phone: customer.phone ?? null, birthDate: customer.birthDate ?? null, rrn: customer.rrn ?? null }
          : null,
      manualName: manualCust ? (customer?.name ?? '') : '',
      insurers: claimInsurers,
      treatment: ev
        ? { date: ev.date, hospital: ev.institution, diagnosis: ev.diagnosisName, procedure: ev.procedureName, treatType: ev.treatType }
        : null
    })
  }
  const goClaimAssistant = (): void => {
    bridgeToClaimWorkspace()
    if (customer) setHubCustomer(customer)
    navigate({ name: 'claim-assistant' })
  }
  const goClaimForm = (): void => {
    bridgeToClaimWorkspace()
    requestClaimFormTab(1)
    navigate({ name: 'claim-form' })
  }

  /* ── 한눈에 3단계 진행 바 + 지금 막힌 곳을 짚어 주는 스마트 가이드 ─────────── */
  const recordByNameSelected = (selectedRecord as { byName?: boolean } | undefined)?.byName === true
  const hasVaultCoverage = useVault && vault.some((p) => (p.extracted?.coverages.length ?? 0) > 0)
  const hasCoverage = hasVaultCoverage || (Boolean(analysisId) && analysisConfirmed)
  const materialsReady =
    source === 'record'
      ? Boolean(recordId) && (!recordByNameSelected || nameRecordConfirmed)
      : Boolean(ingestResult?.ok && ingestConfirmed)
  const step1Done = Boolean(customer) && consent
  const step2Done = step1Done && materialsReady
  const step3Done = Boolean(result)
  const activeStep = !step1Done ? 1 : !step2Done ? 2 : 3
  const steps = [
    { n: 1, label: '고객 선택', sub: '고객 + 동의' },
    { n: 2, label: '자료 연결', sub: '진료기록 + 보유 담보' },
    { n: 3, label: '숨은 보험금 확인', sub: '대조·분석 실행' }
  ]

  type GuideTone = 'warn' | 'info' | 'ok'
  let guide: { tone: GuideTone; text: string; action?: { label: string; testId: string; go: () => void } }
  if (!customer) {
    guide = { tone: 'info', text: '①에서 고객을 먼저 선택해 주세요.' }
  } else if (!consent) {
    guide = { tone: 'warn', text: '고객 동의 확인에 체크해 주세요 — 동의 없이는 분석할 수 없어요.' }
  } else if (source === 'record' && records.length === 0) {
    guide = {
      tone: 'warn',
      text: '진료기록이 아직 없어요 → [고객 건강기록 조회] 버튼을 눌러 주세요.',
      action: { label: '고객 건강기록 조회', testId: 'go-health-record', go: () => navigate({ name: 'health-record' }) }
    }
  } else if (source === 'record' && !recordId) {
    guide = { tone: 'warn', text: '②에서 분석할 진료기록을 선택해 주세요.' }
  } else if (source === 'record' && recordByNameSelected && !nameRecordConfirmed) {
    guide = { tone: 'warn', text: '이름으로 찾은 진료기록이에요 → ‘현재 고객의 것임을 확인’에 체크해 주세요.' }
  } else if (source === 'record' && selectedRecordDemo) {
    guide = { tone: 'warn', text: 'CODEF 데모 응답이에요 — 검토용으로만 분석할 수 있고 서버 저장은 안 됩니다.' }
  } else if (source === 'upload' && !ingestResult) {
    guide = { tone: 'warn', text: '업로드할 진료 파일(JSON)을 먼저 올려 주세요.' }
  } else if (source === 'upload' && !ingestResult?.ok) {
    guide = { tone: 'warn', text: '업로드한 파일을 읽지 못했어요 — 오류 내용을 확인해 주세요.' }
  } else if (source === 'upload' && !ingestConfirmed) {
    guide = { tone: 'warn', text: '업로드 자료가 현재 고객의 것임을 ‘확인’ 체크해 주세요.' }
  } else if (analysisId && !analysisConfirmed) {
    guide = { tone: 'warn', text: '선택한 보장분석이 이 고객 것인지 ‘현재 고객의 것임을 확인’에 체크해 주세요.' }
  } else if (!hasCoverage) {
    guide = {
      tone: 'info',
      text: '보유 담보가 아직 없어요 → [보장분석표 먼저 만들기] 또는 ②의 ‘보유 담보 연결’에서 골라 주세요.',
      action: { label: '보장분석표 먼저 만들기', testId: 'go-coverage', go: () => navigate({ name: 'coverage-before-after' }) }
    }
  } else if (!result) {
    guide = { tone: 'ok', text: '준비 완료! 아래 [숨은 보험금 찾기] 버튼을 누르면 검토 후보를 찾아 드려요.' }
  } else {
    guide = { tone: 'ok', text: `찾은 후보 ${candidates.length}건 — 아래 결과에서 확인하고 [이 건 청구비서로 →] 이어가세요.` }
  }
  const GUIDE_STYLE: Record<GuideTone, string> = {
    warn: 'border-[#fcd34d] bg-[#fffbeb] text-[#92400e]',
    info: 'border-[#cfe3ff] bg-[#f5f9ff] text-[#1957c2]',
    ok: 'border-[#6ee7b7] bg-[#ecfdf5] text-[#065f46]'
  }

  return (
    <div className="space-y-4">
      {/* 헤더 */}
      <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a]">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#e8f3ff]">
            <Compass className="h-5 w-5 text-[#2272eb]" />
          </span>
          <h1 className="text-[19px] font-extrabold text-[#0e1e3a]">보험금 발굴 (검토 지원)</h1>
          <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">진료기록 × 보장분석 × 약관 · 규칙 {CLAIM_RULES_VERSION}</span>
        </div>
        <p className="mt-2 text-[13px] leading-relaxed text-[#64748b]">
          심평원 진료기록·보장분석·약관을 대조해 <b className="text-[#0e1e3a]">검토 후보</b>와 부족 서류를 제시합니다. 지급조건·금액은 검증된 약관/규칙으로만 판단하며, 약관/증빙이 없으면 금액은 <b className="text-[#0e1e3a]">미산정(null)</b>입니다. 이 화면의 결과는 <b className="text-[#0e1e3a]">「검토 전 후보」</b>이며 받을 수 있는 보험금·보험사 지급확정이 아닙니다.
        </p>
      </div>

      {/* 한눈에 보는 큰 3단계 진행 바 */}
      <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-4 py-3 text-[#0e1e3a]" data-testid="claim-finder-steps">
        <ol className="flex items-stretch" aria-label="보험금 발굴 3단계">
          {steps.map((s, i) => {
            const done = s.n === 1 ? step1Done : s.n === 2 ? step2Done : step3Done
            const active = activeStep === s.n && !done
            return (
              <li key={s.n} className={['flex items-center gap-2', i < steps.length - 1 ? 'flex-1' : ''].join(' ')} aria-current={active ? 'step' : undefined}>
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={[
                      'flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[15px] font-black',
                      done
                        ? 'bg-[#d1fae5] text-[#065f46]'
                        : active
                          ? 'bg-[#2272eb] text-white shadow-[0_2px_8px_rgba(34,114,235,0.35)]'
                          : 'bg-[#f1f5f9] text-[#64748b]'
                    ].join(' ')}
                  >
                    {done ? <Check className="h-4 w-4" strokeWidth={3} /> : s.n}
                  </span>
                  <div className="min-w-0">
                    <div
                      className={[
                        'truncate text-[13.5px] font-extrabold sm:text-[15px]',
                        done ? 'text-[#065f46]' : active ? 'text-[#1b64da]' : 'text-[#64748b]'
                      ].join(' ')}
                    >
                      {s.n}. {s.label}
                    </div>
                    <div className="hidden truncate text-[11px] text-[#64748b] sm:block">{s.sub}</div>
                  </div>
                </div>
                {i < steps.length - 1 ? (
                  <div className={['mx-1 hidden h-0.5 min-w-[16px] flex-1 rounded-full sm:block', done ? 'bg-[#6ee7b7]' : 'bg-[#e2e8f0]'].join(' ')} />
                ) : null}
              </li>
            )
          })}
        </ol>
      </div>

      {/* 지금 막힌 곳을 1줄로 짚어 주는 스마트 가이드 */}
      <div
        className={['flex flex-wrap items-center gap-2 rounded-2xl border-2 px-4 py-3 text-[13.5px] font-bold sm:text-[14.5px]', GUIDE_STYLE[guide.tone]].join(' ')}
        data-testid="claim-finder-guide"
      >
        {guide.tone === 'warn' ? (
          <AlertTriangle className="h-5 w-5 shrink-0" />
        ) : guide.tone === 'ok' ? (
          <CheckCircle2 className="h-5 w-5 shrink-0" />
        ) : (
          <Compass className="h-5 w-5 shrink-0" />
        )}
        <span className="min-w-0 flex-1">{guide.text}</span>
        {guide.action ? (
          <button
            type="button"
            onClick={guide.action.go}
            data-testid={guide.action.testId}
            className="inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-xl bg-[#2272eb] px-3.5 py-2 text-[13px] font-extrabold text-white transition hover:brightness-110"
          >
            {guide.action.label} <ArrowRight className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* ① 고객 + 동의 */}
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a] p-4">
          <h2 className="text-[16px] font-extrabold text-[#0e1e3a]">① 고객 · 동의</h2>
          <label className="mt-2 block text-[11px] font-semibold text-[#475569]">고객 선택</label>
          <select value={isManual ? '' : customer?.id ?? ''} onChange={(e) => selectCustomer(e.target.value)} data-testid="customer-select"
            className="mt-1 w-full rounded-lg border border-[#cbd5e1] bg-white px-2 py-2 text-[13px] text-[#0e1e3a] outline-none focus:border-[#2272eb]">
            <option value="">— 고객 선택 —</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>{c.name}{c.phone ? ` (${c.phone})` : ''}</option>
            ))}
          </select>
          <div className="mt-2 flex gap-1.5">
            <input
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applyManualName()
              }}
              placeholder="목록에 없으면 고객 이름 직접 입력"
              className="min-w-0 flex-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-2 text-[13px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb]"
            />
            <button type="button" onClick={applyManualName} disabled={!manualInput.trim()} className="shrink-0 rounded-lg bg-[#2272eb] px-3 text-[12.5px] font-bold text-white disabled:opacity-40">
              이 이름으로 진행
            </button>
          </div>
          {isManual ? (
            <p className="mt-1.5 rounded-lg bg-[#fffbeb] px-2.5 py-1.5 text-[11.5px] font-semibold text-[#92400e]">
              ‘{customer?.name}’ — 고객 목록에 없는 이름입니다. 분석·결과 보기는 되고, 서버 저장은 하지 않습니다.
            </p>
          ) : null}
          <label className="mt-3 flex items-start gap-2 text-[12px] text-[#1e293b]">
            <input type="checkbox" checked={consent} onChange={(e) => onConsent(e.target.checked)} className="mt-0.5" data-testid="consent" />
            <span>고객 동의 확인 — 본 고객의 진료기록·보장자료 대조 분석에 동의받았음. <span className="text-[#64748b]">(동의 없이는 분석 불가. 동의를 해제하면 표시된 결과·검토메모가 즉시 제거됩니다. 서버에서도 소유권·동의를 검증합니다.)</span></span>
          </label>
        </div>

        {/* ② 자료 연결 */}
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a] p-4">
          <h2 className="text-[16px] font-extrabold text-[#0e1e3a]">② 자료 연결</h2>
          <div className="mt-2 flex gap-1.5 text-[11px]">
            <Chip active={source === 'record'} onClick={() => { setSource('record'); invalidateResult() }}>저장된 진료기록</Chip>
            <Chip active={source === 'upload'} onClick={() => { setSource('upload'); invalidateResult() }}>업로드 원본(검토용)</Chip>
          </div>
          {source === 'record' ? (
            <>
              <label className="mt-2 block text-[11px] font-semibold text-[#475569]">진료기록(건강기록 조회 결과)</label>
              <select value={recordId} onChange={(e) => { setRecordId(e.target.value); setNameRecordConfirmed(false); invalidateResult() }} disabled={!customer} data-testid="record-select"
                className="mt-1 w-full rounded-lg border border-[#cbd5e1] bg-white px-2 py-2 text-[13px] text-[#0e1e3a] outline-none focus:border-[#2272eb] disabled:opacity-50">
                <option value="">{customer ? (records.length ? '— 진료기록 선택 —' : '완료된 진료기록 없음(건강기록 조회에서 먼저 조회)') : '먼저 고객 선택'}</option>
                {records.map((r) => (
                  <option key={r.id} value={r.id}>
                    {healthProductLabel(r.product)} · {new Date(r.createdAt).toLocaleDateString('ko-KR')}
                    {(r as { byName?: boolean }).byName ? ' (이름으로 찾음)' : ''}
                    {codefServiceTypeOf(r) === 'demo' ? ' · ⚠ 데모 응답' : ''}
                  </option>
                ))}
              </select>
              {selectedRecordDemo ? (
                <div className="mt-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700" data-testid="record-demo-badge">
                  ⚠ CODEF 데모 응답 — 실제 고객 진료기록이 아닙니다. 검토용으로만 분석할 수 있고, 실데이터로 저장할 수 없습니다.
                </div>
              ) : null}
              {claimStateCounts.claimed + claimStateCounts.unclaimed > 0 ? (
                <p className="mt-1 text-[11px] text-[#64748b]" data-testid="claim-states-note">
                  건강기록 화면 수기 청구 표시: 청구됨 {claimStateCounts.claimed}건 · 미청구 {claimStateCounts.unclaimed}건 — 참고 표시이며 사건별 자동 반영하지 않습니다(보험사 지급 확인 아님). 후보 카드에서 청구 이력을 직접 확인해 고르세요.
                </p>
              ) : null}
              {(records.find((r) => r.id === recordId) as { byName?: boolean } | undefined)?.byName ? (
                <label className="mt-1.5 flex items-start gap-2 text-[11px] text-[#1e293b]">
                  <input type="checkbox" checked={nameRecordConfirmed} onChange={(e) => setNameRecordConfirmed(e.target.checked)} className="mt-0.5" data-testid="name-record-confirm" />
                  <span>
                    이름으로 찾은 기록입니다 — <b>현재 고객</b>의 것임을 확인했습니다. <span className="text-[#64748b]">(분석할 때 이 고객에 연결됩니다)</span>
                  </span>
                </label>
              ) : null}
              {pending.length > 0 ? (
                <div className="mt-2 rounded-lg border border-[#e8dcc0] bg-[#fdf9f0] p-2" data-testid="pending-uploads">
                  <div className="text-[11px] font-bold text-[#8a6a1e]">올린 자료 {pending.length}건 — AI로 읽으면 위 목록에 추가됩니다</div>
                  {pending.map((u) => (
                    <div key={u.id} className="mt-1 flex items-center gap-2 text-[12px]">
                      <span className="min-w-0 flex-1 truncate text-[#334155]">
                        {u.kindLabel} · {new Date(u.createdAt).toLocaleDateString('ko-KR')} · 파일 {u.files.length}개
                      </span>
                      <button
                        type="button"
                        onClick={() => void readUpload(u)}
                        disabled={!!extracting}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#2272eb] px-2 py-1 text-[11px] font-bold text-white disabled:opacity-50"
                      >
                        {extracting === u.id ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                        {extracting === u.id ? '읽는 중…' : 'AI로 읽어 넣기'}
                      </button>
                    </div>
                  ))}
                </div>
              ) : null}
              {extractMsg ? (
                <p className={['mt-1.5 text-[11px] font-semibold', extractMsg.ok ? 'text-emerald-600' : 'text-rose-600'].join(' ')}>{extractMsg.text}</p>
              ) : null}
            </>
          ) : (
            <IngestControls
              busy={ingestBusy}
              result={ingestResult}
              confirmed={ingestConfirmed}
              onFile={onIngestFile}
              onConfirm={setIngestConfirmed}
              aiReading={aiReading}
              onAiFiles={onAiFiles}
            />
          )}
          {/* 고급 설정 — 보장분석·증권 보관함·약관 보관함은 기본 접힘(첫 화면을 깨끗하게) */}
          <details className="mt-3 rounded-xl border border-[#e2e8f0] bg-[#f8fafc]" data-testid="advanced-materials">
            <summary className="flex cursor-pointer flex-wrap items-center gap-1.5 px-3 py-2.5 text-[12.5px] font-bold text-[#334155] [&::-webkit-details-marker]:hidden">
              <span>보유 담보 연결</span>
              <span className="font-semibold text-[#64748b]">(보장분석표 · 증권 보관함 · 약관 보관함)</span>
              <span
                className={[
                  'ml-auto rounded-full border px-2 py-0.5 text-[11px] font-bold',
                  hasCoverage ? 'border-[#6ee7b7] bg-[#d1fae5] text-[#065f46]' : 'border-[#e2e8f0] bg-white text-[#64748b]'
                ].join(' ')}
              >
                {hasCoverage ? '연결됨' : '선택 사항 — 펼쳐서 고르기'}
              </span>
            </summary>
            <div className="border-t border-[#e2e8f0] bg-white px-3 py-3">
          {/* 증권 보관함 — 고객 증권의 담보(AI 판독 저장분)를 가입 담보로 사용 */}
          <div className="rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-2" data-testid="vault-policies">
            <label className="flex items-center gap-2 text-[11px] font-semibold text-[#334155]">
              <input type="checkbox" checked={useVault} onChange={(e) => { setUseVault(e.target.checked); invalidateResult() }} />
              증권 보관함 담보 사용 <span className="text-[#64748b]">({vault.length}건)</span>
            </label>
            {vault.length === 0 ? (
              <p className="mt-1 text-[11px] text-[#64748b]">{customer ? '이 고객의 보관 증권이 없습니다 (총무가 증권 보관함에 올리면 여기에 나옵니다).' : '먼저 고객 선택'}</p>
            ) : (
              vault.map((p) => (
                <div key={p.id} className="mt-1 flex items-center gap-2 text-[12px]">
                  <span className="min-w-0 flex-1 truncate text-[#334155]">
                    {[p.insurer, p.product].filter(Boolean).join(' · ') || p.fileName || '증권'}
                    {p.policyDate ? <span className="text-[#64748b]"> · {p.policyDate}</span> : null}
                  </span>
                  {p.extracted ? (
                    <span className="shrink-0 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">담보 {p.extracted.coverages.length}개</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void readVaultPolicy(p)}
                      disabled={!!vaultBusy}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[#2272eb] px-2 py-1 text-[11px] font-bold text-white disabled:opacity-50"
                    >
                      {vaultBusy === p.id ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                      {vaultBusy === p.id ? '읽는 중…' : 'AI로 담보 읽기'}
                    </button>
                  )}
                </div>
              ))
            )}
            {vaultMsg ? (
              <p className={['mt-1 text-[11px] font-semibold', vaultMsg.ok ? 'text-emerald-600' : 'text-rose-600'].join(' ')}>{vaultMsg.text}</p>
            ) : null}
            <p className="mt-1 text-[10px] text-[#64748b]">※ 판독한 가입금액은 참고값입니다. 면책기간·지급액은 약관 확인 전까지 「확인 필요」로 표시됩니다.</p>
          </div>
          <label className="mt-2 block text-[11px] font-semibold text-[#475569]">보장분석(KB 등 보유 담보) <span className="text-[#64748b]">· 선택</span></label>
          <select value={analysisId} onChange={(e) => { setAnalysisId(e.target.value); setAnalysisConfirmed(false); invalidateResult() }} data-testid="analysis-select"
            className="mt-1 w-full rounded-lg border border-[#cbd5e1] bg-white px-2 py-2 text-[13px] text-[#0e1e3a] outline-none focus:border-[#2272eb]">
            <option value="">— 미연결(약관/서류 필요로 표시) —</option>
            {custBaAnalyses.length > 0 ? (
              <optgroup label="보장분석표 저장본 (기존 보험)">
                {custBaAnalyses.map((b) => (
                  <option key={b.id} value={`ba:${b.id}`}>
                    {b.customerName || '무제'} · 기존 {b.docs.filter((d) => d.kind !== 'after').length}건 · {new Date(b.updatedAt).toLocaleDateString('ko-KR')}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {custAnalyses.length > 0 ? (
              <optgroup label="직접 정리 (수기 보장분석)">
                {custAnalyses.map((a) => (
                  <option key={a.id} value={a.id}>{a.customerName || '무제'} · {new Date(a.updatedAt).toLocaleDateString('ko-KR')}</option>
                ))}
              </optgroup>
            ) : null}
          </select>
          {analysisId ? (
            <label className="mt-1.5 flex items-start gap-2 text-[11px] text-[#1e293b]">
              <input type="checkbox" checked={analysisConfirmed} onChange={(e) => setAnalysisConfirmed(e.target.checked)} className="mt-0.5" data-testid="analysis-confirm" />
              <span>이 보장분석이 <b>현재 고객</b>의 것임을 확인했습니다. <span className="text-[#64748b]">(보장분석에는 안정적 고객 ID가 없어 자동 연결하지 않습니다 — 동명이인·무명 자료 혼입 방지.)</span></span>
            </label>
          ) : null}
          <p className="mt-1 text-[10px] text-[#64748b]">
            약관 보관함: 계산용 {terms.filter((t) => t.summary?.structured).length}건 · 요약만 {terms.filter((t) => !t.summary?.structured && t.summary?.source !== 'web').length}건 · 웹 참고 {terms.filter((t) => t.summary?.source === 'web').length}건 —
            같은 보험사·담보명이면 자동 연결(웹 참고는 제외).
          </p>
          <button
            type="button"
            onClick={() => navigate({ name: 'claim-assistant' })}
            data-testid="go-terms-vault"
            className="mt-1 inline-flex items-center gap-1 rounded-md border border-[#cbd5e1] bg-white px-2 py-1 text-[11px] font-bold text-[#1b64da] transition hover:border-[#2272eb] hover:bg-[#e8f3ff]"
          >
            약관 보관함 → 청구비서
          </button>
            </div>
          </details>
        </div>
      </div>

      {/* ③ 실행 */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <button type="button" onClick={() => void onAnalyze()} disabled={Boolean(busy)} data-testid="analyze"
          className="inline-flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] px-6 py-3 text-[16px] font-extrabold text-white shadow-[0_2px_10px_rgba(34,114,235,0.22)] transition hover:brightness-110 disabled:opacity-50 sm:w-auto">
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <FileSearch className="h-5 w-5" />} 숨은 보험금 찾기 (대조·분석)
        </button>
        {!result && step2Done ? (
          <span className="text-[12.5px] font-semibold text-[#64748b]">진료기록과 보유 담보를 대조해 검토 후보를 찾습니다.</span>
        ) : null}
      </div>

      {notice ? <div className="rounded-xl border border-[#e2e8f0] bg-white px-4 py-2.5 text-[12px] font-semibold text-emerald-700" data-testid="notice">{notice}</div> : null}
      {error ? <div className="rounded-xl border border-[#fda4af] bg-rose-50 px-4 py-2.5 text-[12px] font-semibold text-rose-700" data-testid="error">{error}</div> : null}

      {/* 저장된 분석 이력 — 불러오기(결과·검토 복원). 현재 고객(동의 시) 실데이터만 표시. */}
      {persistenceConfigured ? (
        <details className="rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a]" data-testid="history-details">
          <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-4 py-3 text-[14px] font-extrabold text-[#0e1e3a] [&::-webkit-details-marker]:hidden">
            저장된 분석 이력 보기
            <span className="text-[11.5px] font-semibold text-[#64748b]">
              {customer && consent ? `현재 고객 · ${customer.name} · ${customerSaved.length}건` : '고객 선택 + 동의 확인 후 표시'}
            </span>
          </summary>
        <div className="border-t border-[#e2e8f0] p-4" data-testid="history">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-bold text-[#475569]">저장된 분석 이력</span>
            <span className="text-[10px] text-[#64748b]">사용자 세션(JWT)·RLS 로 본인/관리자 것만 표시</span>
            <button type="button" onClick={refreshSavedRuns} disabled={listBusy} data-testid="history-refresh"
              className="ml-auto inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1 text-[11px] font-bold text-[#1e293b] disabled:opacity-50">
              {listBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}새로고침
            </button>
          </div>
          {listError ? <p className="mt-1 text-[11px] text-rose-700">{listError}</p> : null}

          <div className="mt-2">
            <div className="text-[11px] font-semibold text-[#475569]">현재 고객 {customer ? `· ${customer.name}` : ''}</div>
            {!customer || !consent ? (
              <p className="mt-1 text-[11px] text-[#64748b]">고객 선택 + 동의 확인 시 해당 고객의 저장 분석이 표시됩니다.</p>
            ) : customerSaved.length === 0 ? (
              <p className="mt-1 text-[11px] text-[#64748b]">저장된 분석이 없습니다.</p>
            ) : (
              <ul className="mt-1 space-y-1" data-testid="history-customer-list">
                {customerSaved.map((r) => (
                  <SavedRunRow key={r.id} r={r} busy={loadBusyId === r.id} active={savedRunId === r.id} onLoad={() => loadRun(r)} />
                ))}
              </ul>
            )}
          </div>
        </div>
        </details>
      ) : null}

      {/* ④ 결과 */}
      {result ? (
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a] p-4" data-testid="result">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[16px] font-extrabold text-[#0e1e3a]">④ 검토 결과</h2>
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-[#64748b]">규칙 {result.rulesVersion} · {new Date(result.generatedAt).toLocaleString('ko-KR')}</span>
              {savable ? (
                <button type="button" onClick={() => void onSave()} disabled={saveBusy || Boolean(savedRunId)} data-testid="save"
                  className="inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1 text-[11px] font-bold text-[#1e293b] disabled:opacity-50">
                  {saveBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  {savedRunId ? '저장됨' : '서버에 저장'}
                </button>
              ) : null}
            </div>
          </div>

          {!persistenceConfigured ? (
            <p className="mt-1 text-[10px] text-amber-700">저장 비활성: 서버 미구성 또는 로그인 세션 없음. 현재는 화면에만 보관됩니다.</p>
          ) : null}

          {/* 찾은 후보 N건 · 예상 합계 — 결과 맨 위에 크게 */}
          <div className="mt-3 rounded-2xl border-2 border-[#bfdbfe] bg-[#f5f9ff] px-4 py-3.5" data-testid="result-highlight">
            <div className="text-[12.5px] font-bold text-[#1957c2]">찾은 후보</div>
            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-[30px] font-black leading-none text-[#0e1e3a] sm:text-[34px]">
                {candidates.length}
                <span className="ml-0.5 text-[18px] font-extrabold">건</span>
              </span>
              <span className="text-[18px] font-extrabold text-[#475569]">· 예상 합계</span>
              <span className="text-[26px] font-black leading-none text-[#1b64da] sm:text-[30px]">
                {sum.countedCandidateIds.length === 0 ? '미산정' : `${sum.total.toLocaleString('ko-KR')}원`}
              </span>
            </div>
            <div className="mt-1 text-[11.5px] leading-5 text-[#64748b]">
              {sum.countedCandidateIds.length === 0
                ? `금액 산정 가능 후보 없음 — 조건 검증·증빙·약관이 모두 확인된 후보가 아직 없습니다(미산정 ${sum.uncomputedCount}건 — 0원으로 표시하지 않음).`
                : `조건 확인 후보 중 금액 산정분만 합산(중복 CI·입원일당·수술 등은 1건) · 미산정 ${sum.uncomputedCount}건 제외`}
            </div>
          </div>

          {/* 이 발굴 결과를 다음 단계로 — 고객·보험사를 공용 저장소에 반영 후 이동 */}
          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-2xl border border-[#cfe3ff] bg-white px-3 py-3" data-testid="claim-next-steps">
            <span className="w-full text-[12px] font-extrabold text-[#1957c2] sm:w-auto">이 결과로 이어서</span>
            <button
              type="button"
              onClick={goClaimAssistant}
              disabled={!customer}
              data-testid="to-claim-assistant"
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl border-2 border-[#93c5fd] bg-white px-4 py-2 text-[14.5px] font-extrabold text-[#1957c2] hover:border-[#2272eb] hover:bg-[#e8f3ff] disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
            >
              이 건 청구비서로 <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={goClaimForm}
              disabled={!customer}
              data-testid="to-claim-form"
              className="inline-flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] px-4 py-2 text-[14.5px] font-extrabold text-white shadow-[0_2px_10px_rgba(34,114,235,0.22)] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
            >
              보험금 청구 <ArrowRight className="h-4 w-4" />
            </button>
            <span className="w-full text-[11.5px] text-[#64748b] sm:w-auto">
              {customer?.name ?? '고객 미선택'} · 보험사 {claimInsurers.length}곳
            </span>
          </div>
          {link?.kind === 'upload' ? (
            <p className="mt-1 text-[10px] text-[#64748b]">업로드 원본 분석은 서버 동의 앵커가 없어 저장할 수 없습니다(검토용). 저장하려면 "저장된 진료기록" 을 연결해 분석하세요.</p>
          ) : null}
          {link?.demoSource ? (
            <p className="mt-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700" data-testid="demo-source-badge">
              ⚠ CODEF 데모 응답 기반 분석 — 실제 고객 진료기록이 아니며 실데이터로 저장할 수 없습니다(CODEF_SERVICE_TYPE=api 설정 후 다시 조회).
            </p>
          ) : null}

          {/* 합계(검토 전 후보) 주의 */}
          <div className="mt-2 flex items-start gap-2 rounded-xl border border-[#fcd34d] bg-[#fffbeb] px-3 py-2 text-[12px] text-[#92400e]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <b>「검토 전 후보」입니다.</b> 이는 "받을 수 있는 보험금"이 아니며 보험사 지급확정과 다릅니다. 각 건은 사람 검토·증빙 확인이 필요합니다.
              {sum.countedCandidateIds.length === 0 ? ` (미산정 ${sum.uncomputedCount}건 — 0원으로 표시하지 않음)` : ''}
            </div>
          </div>

          {/* 상태 필터 — 자주 안 쓰는 고급 필터라 접어 둔다 */}
          <details className="mt-3 rounded-xl border border-[#e2e8f0] bg-[#f8fafc]" data-testid="status-filter-details">
            <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-3 py-2 text-[12.5px] font-bold text-[#334155] [&::-webkit-details-marker]:hidden">
              <span>상태별 필터</span>
              <span className="font-semibold text-[#64748b]">
                현재: {filter === 'ALL' ? `전체 ${candidates.length}건` : `${STATUS_LABEL[filter]} ${counts[filter] ?? 0}건`}
              </span>
              {filter !== 'ALL' ? (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.preventDefault()
                    dispatch({ type: 'SET_FILTER', filter: 'ALL' })
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      dispatch({ type: 'SET_FILTER', filter: 'ALL' })
                    }
                  }}
                  className="ml-auto rounded-lg border border-[#93c5fd] bg-white px-2.5 py-1 text-[11.5px] font-bold text-[#1957c2] hover:border-[#2272eb]"
                >
                  전체 보기로
                </span>
              ) : null}
            </summary>
            <div className="flex flex-wrap gap-1.5 border-t border-[#e2e8f0] px-3 py-2.5">
              <Chip active={filter === 'ALL'} onClick={() => dispatch({ type: 'SET_FILTER', filter: 'ALL' })}>전체 {candidates.length}</Chip>
              {STATUS_ORDER.map((s) => (
                <Chip key={s} active={filter === s} onClick={() => dispatch({ type: 'SET_FILTER', filter: s })}>{STATUS_LABEL[s]} {counts[s] ?? 0}</Chip>
              ))}
            </div>
          </details>

          {result.warnings.length ? (
            <details className="mt-2 text-[11px] text-[#64748b]">
              <summary className="cursor-pointer font-semibold">경고/미확인 {result.warnings.length}건</summary>
              <ul className="mt-1 list-disc pl-5">{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
            </details>
          ) : null}

          <div className="mt-3 space-y-2.5">
            {shown.length === 0 ? (
              <p className="text-[12px] text-[#64748b]">해당 상태의 후보가 없습니다.</p>
            ) : (
              shown.map((c) => {
                const tid = c.treatmentEventIds[0] ?? ''
                const tr = effectiveEvents.find((e) => e.id === tid)
                const vEntry = verifications.find((v) => v.treatmentEventId === tid && v.coverageId === c.coverageId)
                return (
                  <CandidateCard
                    key={c.id}
                    c={c}
                    event={tr ?? null}
                    review={review[c.id]}
                    onReview={(patch) => dispatch({ type: 'SET_REVIEW', id: c.id, patch })}
                    canSaveReview={Boolean(savedRunId)}
                    reviewBusy={reviewBusy === c.id}
                    onSaveReview={() => void onSaveReview(c)}
                    editable={Boolean(analysisBase) && link?.source != null}
                    conditionChecked={isConditionVerified(verifications, tid, c.coverageId)}
                    conditionNote={vEntry?.note ?? ''}
                    historyChoice={claimHistoryChoiceOf(histories, tid, c.coverageId)}
                    evidence={{
                      surgeryVerified: tr?.surgeryVerified === true,
                      inpatientVerified: tr?.inpatientVerified === true,
                      admissionDays: tr?.admissionDays ?? null
                    }}
                    onCondition={(checked, note) => {
                      const nextV = setConditionVerification(verifications, tid, c.coverageId, checked, note)
                      setVerifications(nextV)
                      recomputeWithChecks({ verifications: nextV })
                    }}
                    onConditionNoteChange={(note) => {
                      setVerifications((list) => setConditionNote(list, tid, c.coverageId, note))
                    }}
                    onConditionNoteBlur={(note) => {
                      const nextV = setConditionNote(verifications, tid, c.coverageId, note)
                      setVerifications(nextV)
                      if (isConditionVerified(nextV, tid, c.coverageId)) recomputeWithChecks({ verifications: nextV })
                    }}
                    onHistory={(choice) => {
                      const nextH = setClaimHistoryChoice(histories, { treatmentEventId: tid, coverageId: c.coverageId, date: tr?.date }, choice)
                      setHistories(nextH)
                      recomputeWithChecks({ histories: nextH })
                    }}
                    onEvidence={(patch) => {
                      const nextE = setEvidence(evidence, tid, patch)
                      setEvidenceState(nextE)
                      recomputeWithChecks({ evidence: nextE })
                    }}
                  />
                )
              })
            )}
          </div>
          <p className="mt-3 text-[10px] text-[#64748b]">
            ※ 사람 검토(상태 수정·메모)는 화면에 즉시 반영됩니다. 서버 검토이력은 먼저 "서버에 저장" 후 후보별 "검토 저장" 으로 기록합니다(사용자 세션 JWT → RLS 가 소유권·동의·교차접근을 강제).
          </p>
        </div>
      ) : null}
    </div>
  )
}

/** 업로드 원본 점검 컨트롤(부모가 scope/세대 관리). */
function IngestControls({
  busy,
  result,
  confirmed,
  onFile,
  onConfirm,
  aiReading,
  onAiFiles
}: {
  busy: boolean
  result: IngestResult | null
  confirmed: boolean
  onFile: (f: File | undefined) => void | Promise<void>
  onConfirm: (v: boolean) => void
  aiReading: string | null
  onAiFiles: (files: FileList | null) => void | Promise<void>
}): JSX.Element {
  return (
    <div className="mt-2">
      {/* 스캔 청구서류·진료서류 — AI로 읽기 */}
      <div className="rounded-xl border border-[#bfdbfe] bg-[#eff6ff] p-3">
        <div className="text-[13px] font-extrabold text-[#0e1e3a]">스캔 서류 AI로 읽기</div>
        <p className="mt-0.5 text-[11.5px] leading-relaxed text-[#334155]">
          진단서·입퇴원확인서·진료비 영수증·진료내역 등 <b>스캔 PDF나 사진</b>을 올리면 AI가 진료 날짜·병명을 읽어 분석에 넣습니다. 여러 개 한 번에 올려도 됩니다.
        </p>
        <label className={`mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-[12.5px] font-bold text-white ${aiReading ? 'bg-[#94a3b8]' : 'bg-[#2272eb] hover:brightness-110'}`}>
          {aiReading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
          {aiReading ?? '서류 올리기 (PDF·사진)'}
          <input
            type="file"
            multiple
            accept=".pdf,application/pdf,image/*"
            disabled={!!aiReading}
            data-testid="ai-scan-files"
            onChange={(e) => {
              void onAiFiles(e.target.files)
              e.target.value = ''
            }}
            className="hidden"
          />
        </label>
      </div>
      <div className="mt-3 text-[11px] font-bold text-[#475569]">또는 원본 파일 점검</div>
      <p className="text-[11px] leading-relaxed text-[#64748b]">
        심평원 진료 <b>JSON</b> 또는 KB 보장분석 <b>PDF</b> 원본의 형식·크기를 검증하고, 원본 해시(provenance)·추출 가능 여부를 확인합니다.
        JSON 은 관측된 필드만 매핑(추측 안 함), PDF 는 <b>자동 담보 추출 안 함</b>(페이지 원문만, 사람이 약관 대조·입력). 실포맷 정확도 미검증.
      </p>
      <input type="file" accept=".json,application/json,.pdf,application/pdf" data-testid="ingest-file"
        onChange={(e) => void onFile(e.target.files?.[0])}
        className="mt-2 block w-full text-[12px] text-[#334155] file:mr-3 file:rounded-lg file:border file:border-[#cbd5e1] file:bg-white file:px-3 file:py-1.5 file:text-[12px] file:font-bold file:text-[#1e293b]" />
      {busy ? <p className="mt-2 text-[12px] text-[#64748b]"><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" />검증 중…</p> : null}
      {result ? (
        <div className={`mt-2 rounded-xl border px-3 py-2.5 text-[12px] ${result.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`} data-testid="ingest-result">
          <div className="font-bold">{result.ok ? '검증 통과' : '검증 실패/확인 필요'} — {result.fileName} ({result.bytes.toLocaleString('ko-KR')}B)</div>
          <div className="mt-0.5 text-[11px]">
            종류: {result.kind ?? '미상'} {result.fileHash ? `· hash:${result.fileHash.slice(0, 12)}…` : ''}
            {result.kind === 'health_record_json' && result.events ? ` · 진료 이벤트 ${result.events.length}건` : ''}
            {result.kind === 'coverage_pdf' && result.pages ? ` · 페이지 ${result.pages.length}개(사람 확인 필요)` : ''}
          </div>
          {result.errors.length ? <ul className="mt-1 list-disc pl-5">{result.errors.map((e, i) => <li key={i}>{e}</li>)}</ul> : null}
          {result.warnings.length ? (
            <details className="mt-1 text-[11px]">
              <summary className="cursor-pointer font-semibold">경고 {result.warnings.length}건</summary>
              <ul className="mt-1 list-disc pl-5">{result.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
            </details>
          ) : null}
          {result.ok && result.kind === 'health_record_json' ? (
            <label className="mt-1.5 flex items-start gap-2 text-[11px]">
              <input type="checkbox" checked={confirmed} onChange={(e) => onConfirm(e.target.checked)} className="mt-0.5" data-testid="ingest-confirm" />
              <span>이 업로드 자료가 <b>현재 고객</b>의 진료기록임을 확인했습니다(업로드엔 고객 식별자가 없어 수동 확인 필요).</span>
            </label>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function SavedRunRow({ r, busy, active, onLoad }: { r: SavedRunSummary; busy: boolean; active: boolean; onLoad: () => void }): JSX.Element {
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[11px]">
      <span className="font-mono text-[#475569]">{r.id.slice(0, 8)}…</span>
      <span className="text-[#64748b]">규칙 {r.rulesVersion || '?'}</span>
      <span className="text-[#64748b]">{r.createdAt ? new Date(r.createdAt).toLocaleString('ko-KR') : ''}</span>
      {active ? <span className="rounded-full border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[9px] font-bold text-emerald-700">현재 로드됨</span> : null}
      <button type="button" onClick={onLoad} disabled={busy || active} data-testid="history-load"
        className="ml-auto rounded border border-[#cbd5e1] bg-white px-2 py-0.5 text-[11px] font-bold text-[#1e293b] disabled:opacity-50">
        {busy ? '불러오는 중…' : active ? '불러옴' : '불러오기'}
      </button>
    </li>
  )
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }): JSX.Element {
  return (
    <button type="button" onClick={onClick}
      className={`rounded-full border px-2.5 py-1 text-[11px] font-bold ${active ? 'border-[#2272eb] bg-[#fdf7ea] text-[#8a6a1f]' : 'border-[#cbd5e1] bg-white text-[#475569]'}`}>
      {children}
    </button>
  )
}

function CandidateCard({
  c,
  event,
  review,
  onReview,
  canSaveReview,
  reviewBusy,
  onSaveReview,
  editable,
  conditionChecked,
  conditionNote,
  historyChoice,
  evidence,
  onCondition,
  onConditionNoteChange,
  onConditionNoteBlur,
  onHistory,
  onEvidence
}: {
  c: ClaimCandidate
  /** 이 후보가 나온 진료 1건 — FC가 고객에게 "어느 진료 건인지" 바로 짚어 설명할 수 있게 카드에 표시한다. */
  event?: TreatmentEvent | null
  review?: { status?: ClaimStatus; note?: string }
  onReview: (patch: { status?: ClaimStatus; note?: string }) => void
  canSaveReview: boolean
  reviewBusy: boolean
  onSaveReview: () => void
  editable: boolean
  conditionChecked: boolean
  conditionNote: string
  historyChoice: ClaimHistoryChoice
  evidence: { surgeryVerified: boolean; inpatientVerified: boolean; admissionDays: number | null }
  onCondition: (checked: boolean, note: string) => void
  onConditionNoteChange: (note: string) => void
  onConditionNoteBlur: (note: string) => void
  onHistory: (choice: ClaimHistoryChoice) => void
  onEvidence: (patch: { surgeryVerified?: boolean; inpatientVerified?: boolean; admissionDays?: number | null }) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState(conditionNote)
  useEffect(() => {
    setNote(conditionNote)
  }, [conditionNote])
  const effStatus = review?.status ?? c.status
  const showVerify = editable && c.status !== 'EXCLUDED' && c.status !== 'ALREADY_PAID'
  return (
    <div className="rounded-xl border border-[#e2e8f0] bg-white p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${STATUS_TONE[effStatus]}`}>{STATUS_LABEL[effStatus]}</span>
        <span className="text-[13px] font-bold text-[#0e1e3a]">{c.coverageName}</span>
        <span className="text-[11px] text-[#64748b]">{c.insurer} · {CATEGORY_LABEL[c.category] ?? c.category}</span>
        <span className="ml-auto text-[12px] font-bold text-[#8a6a1f]">{wonOrNull(c.estimatedAmount)}</span>
      </div>
      {event ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[#334155]" data-testid="candidate-event">
          <span className="rounded-md border border-[#dbe7f5] bg-[#f5f9ff] px-1.5 py-0.5 font-bold tabular-nums text-[#1b64da]">{ymdDot(event.date)}</span>
          {event.institution ? <span className="font-semibold">{event.institution}</span> : null}
          {event.treatType ? <span className="rounded-full bg-[#f1f5f9] px-1.5 py-0.5 text-[10.5px] font-bold text-[#475569]">{event.treatType}</span> : null}
          {event.diagnosisName ? <span>상병 <b className="text-[#0e1e3a]">{event.diagnosisName}</b></span> : null}
          {event.procedureName ? <span>수술·처치 <b className="text-[#0e1e3a]">{event.procedureName}</b></span> : null}
        </div>
      ) : null}
      {c.amountBasis ? <p className="mt-1 text-[11px] text-[#64748b]">금액 근거: {c.amountBasis}</p> : <p className="mt-1 text-[11px] text-[#64748b]">금액 근거: 미산정(약관/증빙 필요)</p>}
      <ul className="mt-1.5 list-disc pl-5 text-[11px] leading-relaxed text-[#334155]">
        {c.reasons.map((r, i) => <li key={i}>{r}</li>)}
      </ul>
      {c.missingDocs.length ? (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {c.missingDocs.map((m) => (
            <span key={m.code} title={m.reason} className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700">필요: {m.label}</span>
          ))}
        </div>
      ) : null}
      {c.dedupeGroupId ? <p className="mt-1 text-[10px] text-[#64748b]">중복 합산 방지 그룹: {c.dedupeGroupId}</p> : null}

      {showVerify ? (
        <div className="mt-2 rounded-lg border border-[#dbe7f5] bg-[#f5f9ff] p-2.5 text-[11px] text-[#1e293b]" data-testid="verify-panel">
          <div className="font-bold text-[#1b64da]">약관 대조 확인(조건 검증) — 사람 확인</div>
          <label className="mt-1 flex items-start gap-2">
            <input type="checkbox" checked={conditionChecked} onChange={(e) => onCondition(e.target.checked, note)} data-testid="verify-condition" className="mt-0.5" />
            <span>이 담보의 지급조건이 이 진료에 부합함을 약관과 대조해 확인했습니다. <span className="text-[#64748b]">(체크해야 지급조건 검증으로 인정 — 보험사 지급확정 아님)</span></span>
          </label>
          <input
            value={note}
            onChange={(e) => { setNote(e.target.value); if (conditionChecked) onConditionNoteChange(e.target.value) }}
            onBlur={() => onConditionNoteBlur(note)}
            disabled={!conditionChecked}
            placeholder="근거 메모(예: 약관 제○조 지급조건 부합 — 진단서 확인)"
            data-testid="verify-note"
            className="mt-1 w-full rounded border border-[#cbd5e1] bg-white px-2 py-1 text-[11px] text-[#0e1e3a] disabled:opacity-50"
          />
          {c.category === 'surgery' ? (
            <label className="mt-1 flex items-start gap-2">
              <input type="checkbox" checked={evidence.surgeryVerified} onChange={(e) => onEvidence({ surgeryVerified: e.target.checked })} data-testid="evidence-surgery" className="mt-0.5" />
              <span>수술 확인서(수술명·수술일)를 확인했습니다 — 수술 근거 검증.</span>
            </label>
          ) : null}
          {c.category === 'hospitalization_daily' ? (
            <div className="mt-1 space-y-1">
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={evidence.inpatientVerified} onChange={(e) => onEvidence({ inpatientVerified: e.target.checked })} data-testid="evidence-inpatient" className="mt-0.5" />
                <span>입·퇴원 확인서를 확인했습니다 — 입원 근거 검증.</span>
              </label>
              <label className="flex items-center gap-1.5">
                <span className="font-semibold text-[#475569]">검증 입원일수</span>
                <input
                  type="number"
                  min={1}
                  value={evidence.admissionDays ?? ''}
                  onChange={(e) => {
                    const raw = e.target.value
                    onEvidence({ admissionDays: raw === '' ? null : Math.max(1, Math.floor(Number(raw) || 0)) })
                  }}
                  data-testid="evidence-admission-days"
                  className="w-16 rounded border border-[#cbd5e1] bg-white px-1.5 py-0.5 text-[11px] text-[#0e1e3a]"
                />
                <span className="text-[#64748b]">일(확인서와 대조)</span>
              </label>
            </div>
          ) : null}
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[#475569]">청구 이력(보험사 확인):</span>
            <select value={historyChoice} onChange={(e) => onHistory(e.target.value as ClaimHistoryChoice)} data-testid="claim-history"
              className="rounded border border-[#cbd5e1] bg-white px-1.5 py-1 text-[11px] text-[#0e1e3a]">
              {CLAIM_HISTORY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <p className="mt-1 text-[10px] text-[#64748b]">※ 사람이 확인해 체크/선택한 값만 엔진에 전달됩니다. 확인 전에는 금액 미산정·청구 이력 미확인으로 보수적으로 유지됩니다.</p>
        </div>
      ) : null}

      <button type="button" onClick={() => setOpen((v) => !v)} className="mt-2 text-[11px] font-semibold text-[#475569] hover:text-[#1e293b]">
        {open ? '원본 대조·검토 접기' : '원본 대조·검토 열기'}
      </button>
      {open ? (
        <div className="mt-2 space-y-2 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-2.5 text-[11px] text-[#1e293b]">
          <div>
            <div className="font-semibold text-[#475569]">원본 대조(provenance)</div>
            <ul className="mt-0.5 list-disc pl-5">
              {c.sources.map((s, i) => (
                <li key={i}>
                  {s.kind}
                  {s.jsonPath ? ` · ${s.jsonPath}` : ''}
                  {s.fileHash ? ` · hash:${s.fileHash.slice(0, 10)}…` : ''}
                  {s.page != null ? ` · p.${s.page}` : ''}
                  {s.clauseId ? ` · 약관:${s.clauseId}@${s.clauseVersion ?? '?'}` : ''}
                  {s.note ? ` · ${s.note}` : ''}
                </li>
              ))}
            </ul>
            <div className="mt-0.5 text-[#64748b]">연결 진료: {c.treatmentEventIds.join(', ')} · 규칙 {c.rulesVersion}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[#475569]">사람 검토:</span>
            <select value={review?.status ?? c.status} onChange={(e) => onReview({ status: e.target.value as ClaimStatus })} data-testid="review-status"
              className="rounded border border-[#cbd5e1] bg-white px-1.5 py-1 text-[11px] text-[#0e1e3a]">
              {STATUS_ORDER.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
            <input value={review?.note ?? ''} onChange={(e) => onReview({ note: e.target.value })} placeholder="검토 메모" data-testid="review-note"
              className="min-w-0 flex-1 rounded border border-[#cbd5e1] bg-white px-2 py-1 text-[11px] text-[#0e1e3a]" />
            {canSaveReview ? (
              <button type="button" onClick={onSaveReview} disabled={reviewBusy}
                className="rounded border border-[#cbd5e1] bg-white px-2 py-1 text-[11px] font-bold text-[#1e293b] disabled:opacity-50">
                {reviewBusy ? '저장 중…' : '검토 저장'}
              </button>
            ) : (
              <span className="text-[10px] text-[#64748b]">검토 서버 저장은 "서버에 저장" 후 가능</span>
            )}
          </div>
        </div>
      ) : null}
    </div>
  )
}

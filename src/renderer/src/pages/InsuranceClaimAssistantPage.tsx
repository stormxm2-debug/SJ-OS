import { buildBenefitMessage } from '@renderer/services/insurance-claim/claimBenefitGroups'
import ClaimBenefitGlance from '@renderer/components/insurance-claim/ClaimBenefitGlance'
import ClaimPrecedentPanel from '@renderer/components/insurance-claim/ClaimPrecedentPanel'
import { tierTotals } from '@renderer/services/insurance-claim/claimTiers'
import { useOutsideClose } from '@renderer/hooks/useOutsideClose'
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import FileDropZone from '@renderer/components/ui/FileDropZone'
import {
  ShieldCheck,
  Loader2,
  AlertTriangle,
  Copy,
  Check,
  Sparkles,
  UploadCloud,
  FileText,
  Image as ImageIcon,
  X,
  Scale,
  BadgeCheck,
  Gem,
  Search,
  User,
  RotateCcw,
  Send,
  History,
  ChevronDown,
  ChevronUp,
  Hourglass,
  ArrowRight,
  Receipt
} from 'lucide-react'
import {
  deepReviewClaim,
  generateAppeal,
  listClaimAnalyses,
  won,
  fileSizeIssue,
  type ClaimExpertResult,
  type ClaimProgress,
  type ClaimAppeal,
  type SavedClaimAnalysis
} from '@renderer/services/insurance-claim/claimExpertService'
import {
  enqueueClaimJob,
  getClaimJobs,
  subscribeClaimJobs,
  markClaimJobSeen,
  removeClaimJob,
  claimProgressPct,
  type ClaimJob
} from '@renderer/services/insurance-claim/claimJobManager'
import { listCustomers } from '@renderer/services/commercial/customerService'
import { useSession } from '@renderer/navigation/SessionContext'
import {
  deletePolicyTerm,
  restructurePolicyTerm,
  listPolicyTerms,
  registerPolicyTerm,
  type PolicyTerm
} from '@renderer/services/insurance-claim/policyTermsService'
import { getHubCustomer, setHubCustomer, subscribeHubCustomer } from '@renderer/services/insurance-hub/insuranceHubStore'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import {
  addClaimAttachedFiles,
  applyAssistantResultToWorkspace,
  clearClaimAttachedFiles,
  isClaimDocFile,
  removeClaimAttachedFile,
  requestClaimFormTab,
  useClaimWorkspace
} from '@renderer/services/insurance-claim/claimWorkspaceStore'
import InsuranceHubBar from '@renderer/components/insurance-hub/InsuranceHubBar'
import type { CustomerRecord } from '@shared/commercial/models'
import ClaimFaxPanel from '@renderer/components/insurance-claim/ClaimFaxPanel'
import ClaimCompanyCards from '@renderer/components/insurance-claim/ClaimCompanyCards'
import {
  claimFileKey,
  coverageDocSummary,
  guessClaimFileKind,
  type ClaimFileKind
} from '@renderer/services/insurance-claim/claimCoverageDocs'
import FaxUsageCard from '@renderer/components/insurance-claim/FaxUsageCard'
import { copyText } from '@renderer/services/share/clipboard'
import { PhoneLink } from '../components/ui/PhoneLink'

/**
 * 보험금 청구비서 완전판 — Claude 기반 보상전문가.
 *
 * 1) 서류 무제한 업로드(증권·약관·병원서류·건강자료) → 배치 판독
 * 2) 회사별·담보별 예상 보험금 + 약관 조항 인용 + 숨은 청구(소멸시효)
 * 3) 고객 발송 안내문 + 부지급 시 재검토(이의) 요청서 생성
 * 고객을 선택하면 결과가 고객 기록에 자동 저장된다. 서류는 저장되지 않는다.
 *
 * 분석 실행은 claimJobManager(백그라운드 큐)에 위임 — 다른 화면으로 이동해도
 * 계속 진행되고, 여러 건을 연달아 걸 수 있으며, 완료되면 토스트+OS 알림이 뜬다.
 */

type Phase = 'upload' | 'analyzing' | 'result'
/** 결과 화면 4탭 — ① 받을 돈 / ② 주의·판례 / ③ 보내기·팩스 / ④ 서류·이의 */
type ResultTab = 'money' | 'caution' | 'send' | 'docs'

const DOC_TYPE_STYLE: Record<string, string> = {
  증권: 'border-[#cfe3ff] bg-[#e8f3ff] text-[#1b64da]',
  약관: 'border-violet-200 bg-violet-50 text-violet-700',
  진단서: 'border-rose-200 bg-rose-50 text-rose-700',
  입퇴원확인서: 'border-rose-200 bg-rose-50 text-rose-700',
  수술확인서: 'border-rose-200 bg-rose-50 text-rose-700',
  진료비영수증: 'border-amber-200 bg-amber-50 text-amber-700',
  검진결과: 'border-sky-200 bg-sky-50 text-sky-700',
  보장분석: 'border-[#cfe3ff] bg-[#e8f3ff] text-[#1b64da]',
  기타: 'border-[#e2e8f0] bg-[#f8fafc] text-[#475569]'
}

export default function InsuranceClaimAssistantPage(): JSX.Element {
  const { session } = useSession()
  const { navigate } = useNavigation()
  // 첨부 서류는 ③ 보험금 청구서 Step 3 와 공유하는 공용 메모리 저장소에만 둔다(localStorage·DB 저장 금지).
  const ws = useClaimWorkspace()
  const files = ws.attachedFiles
  const [phase, setPhase] = useState<Phase>('upload')
  // 탭 전환은 보이기만 바꾼다 — 입력값·생성된 요청서·복사 상태는 모두 상위 state 에 그대로 남는다.
  const [resultTab, setResultTab] = useState<ResultTab>('money')
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const [customerQuery, setCustomerQuery] = useState('')
  // 보험 허브의 "현재 작업 중 고객"과 양방향 동기화 — 다른 도구에서 골라도 이어진다
  const [customer, setCustomer] = useState<CustomerRecord | null>(() => getHubCustomer())
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerRef = useRef<HTMLDivElement>(null)
  useOutsideClose(pickerRef, pickerOpen, () => setPickerOpen(false))

  // 백그라운드 작업 매니저 구독 — 페이지를 떠나도 분석은 매니저가 계속 진행한다
  const [jobs, setJobs] = useState<ClaimJob[]>(() => [...getClaimJobs()])
  const [viewJobId, setViewJobId] = useState<string | null>(null)
  /** 지난 분석(고객 기록)에서 불러온 결과 — 작업 결과와 구분해 보관. */
  const [pastResult, setPastResult] = useState<ClaimExpertResult | null>(null)

  const [past, setPast] = useState<SavedClaimAnalysis[]>([])
  const [pastOpen, setPastOpen] = useState(false)

  const [message, setMessage] = useState('')
  // 고객 안내문 — 기본은 보장별 정리, [AI 문장]으로 AI가 쓴 안내문
  const [msgMode, setMsgMode] = useState<'benefit' | 'ai'>('benefit')
  const messageFor = (r: ClaimExpertResult, name: string | null | undefined, mode: 'benefit' | 'ai'): string =>
    mode === 'benefit' && r.companies.length > 0 ? buildBenefitMessage(r, name) : (r.customerMessage ?? '')
  const [copiedMsg, setCopiedMsg] = useState(false)

  const [rejection, setRejection] = useState('')
  const [appealLoading, setAppealLoading] = useState(false)
  const [appeal, setAppeal] = useState<ClaimAppeal | null>(null)
  const [appealError, setAppealError] = useState('')
  /** 재검토 요청서용 원본 재첨부 (선택) — 거절 사유가 서류 내용을 다툴 때 AI가 원문을 다시 읽는다. */
  const [appealFiles, setAppealFiles] = useState<File[]>([])
  const [copiedAppeal, setCopiedAppeal] = useState(false)

  // 약관 보관함 — 한 번 등록하면 같은 상품 분석이 영구히 빨라진다
  const [terms, setTerms] = useState<PolicyTerm[]>([])
  const [forcedTermIds, setForcedTermIds] = useState<string[]>([])
  const [regInsurer, setRegInsurer] = useState('')
  const [regProduct, setRegProduct] = useState('')
  const [regBusy, setRegBusy] = useState(false)
  const [regMsg, setRegMsg] = useState('')
  const termsFileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    void listPolicyTerms().then((r) => {
      setTerms(r.items)
      setTermsLoadErr(!r.ok)
    })
  }, [])

  const registerTerms = async (file: File | null): Promise<void> => {
    if (!file) return
    setRegBusy(true)
    setRegMsg('')
    const res = await registerPolicyTerm({
      file,
      insurer: regInsurer,
      productName: regProduct,
      onProgress: (m) => setRegMsg(m)
    })
    setRegBusy(false)
    if (!res.ok || !res.term) {
      setRegMsg(res.error ?? '등록 실패')
      return
    }
    setTerms((prev) => [res.term as PolicyTerm, ...prev])
    setRegInsurer('')
    setRegProduct('')
    setRegMsg(`✓ 등록 완료 — 조항 ${res.term.summary.clauses.length}개 요약됨. 이제 이 상품 분석이 빨라집니다.`)
  }

  // 구조화 값이 없는 옛 등록분 → 원본으로 다시 읽어 면책·감액·지급비율 채우기
  const [restructuring, setRestructuring] = useState<string | null>(null)
  const restructure = async (t: PolicyTerm): Promise<void> => {
    if (restructuring) return
    setRestructuring(t.id)
    setRegMsg('약관을 다시 정독하는 중… (1~2분)')
    const res = await restructurePolicyTerm(t)
    setRestructuring(null)
    if (!res.ok || !res.term) {
      setRegMsg(res.error ?? '다시 읽기 실패')
      return
    }
    setTerms((prev) => prev.map((x) => (x.id === t.id ? (res.term as PolicyTerm) : x)))
    setRegMsg(`✓ 다시 읽기 완료 — 조항 ${res.term.summary.clauses.length}개 (면책·감액·지급비율 포함).`)
  }

  const removeTerm = async (t: PolicyTerm): Promise<void> => {
    if (typeof window !== 'undefined' && !window.confirm(`보관함에서 "${t.insurer} ${t.productName}" 약관을 삭제할까요?`)) return
    const res = await deletePolicyTerm(t)
    if (!res.ok) {
      setRegMsg(res.error ?? '삭제 실패')
      return
    }
    setTerms((prev) => prev.filter((x) => x.id !== t.id))
  }

  // 조회 실패 무통보 방지 플래그 — 고객/이력/약관 각각 안내를 띄운다.
  const [custLoadErr, setCustLoadErr] = useState(false)
  const [pastLoadErr, setPastLoadErr] = useState(false)
  const [termsLoadErr, setTermsLoadErr] = useState(false)

  // 고객 목록 (선택은 옵션 — 선택 시 결과가 고객 기록에 저장된다)
  useEffect(() => {
    void listCustomers().then((r) => {
      if (r.ok) setCustomers(r.customers)
      setCustLoadErr(!r.ok)
    })
    return subscribeHubCustomer(setCustomer)
  }, [])

  // 고객 선택 시 지난 분석 이력 로드
  useEffect(() => {
    if (!customer) {
      setPast([])
      setPastLoadErr(false)
      return
    }
    void listClaimAnalyses(customer.id).then((r) => {
      setPast(r.items)
      setPastLoadErr(!r.ok)
    })
  }, [customer])

  // 고객 목록에 없는 사람도 이름만 적고 진행 (2026-12-23 대표 지시) — 저장은 안 하고 분석·결과만
  const [manualName, setManualName] = useState('')
  const filteredCustomers = useMemo(() => {
    const q = customerQuery.trim().toLowerCase()
    // 검색칸에는 내 담당 고객만 — 전체 목록(customers)은 지난 청구 건의 고객 이름 조회에 그대로 쓴다.
    const mine = customers.filter((c) => c.ownerStaffId === session.id)
    if (!q) return mine.slice(0, 8)
    return mine.filter((c) => c.name.toLowerCase().includes(q) || (c.phone ?? '').includes(q)).slice(0, 8)
  }, [customers, customerQuery, session.id])

  const addFiles = (incoming: FileList | File[]): void => {
    const ok = Array.from(incoming).filter(isClaimDocFile)
    if (ok.length > 0) addClaimAttachedFiles(ok)
  }

  const onPick = (e: ChangeEvent<HTMLInputElement>): void => {
    if (e.target.files) addFiles(e.target.files)
    e.target.value = ''
  }
  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    setDragOver(false)
    if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files)
  }

  // 파일 쓰임새(병원 서류 / 보장분석·증권) — 이름으로 짐작하고, 사용자가 누르면 그 값을 따른다.
  const [kindOverride, setKindOverride] = useState<Record<string, ClaimFileKind>>({})
  const kindOf = (f: File): ClaimFileKind => kindOverride[claimFileKey(f)] ?? guessClaimFileKind(f.name)
  const setKind = (f: File, kind: ClaimFileKind): void => setKindOverride((m) => ({ ...m, [claimFileKey(f)]: kind }))
  const coverageKeysOf = (list: File[]): string[] => list.filter((f) => kindOf(f) === 'coverage').map((f) => claimFileKey(f))
  const coverageCount = files.filter((f) => kindOf(f) === 'coverage').length

  const totalMb = (files.reduce((s, f) => s + f.size, 0) / 1024 / 1024).toFixed(1)
  const sizeIssues = files.map(fileSizeIssue).filter((m): m is string => Boolean(m))

  // 작업 매니저 구독 — 진행률·완료·저장 상태가 바뀔 때마다 갱신
  useEffect(() => {
    return subscribeClaimJobs(() => setJobs([...getClaimJobs()]))
  }, [])

  const viewJob = useMemo(() => jobs.find((j) => j.id === viewJobId) ?? null, [jobs, viewJobId])

  /** 완료된 작업 결과 열기 — seen 처리 + 결과 화면 전환. */
  const openJob = (id: string): void => {
    const j = getClaimJobs().find((x) => x.id === id)
    if (!j?.result) return
    markClaimJobSeen(id)
    setViewJobId(id)
    setPastResult(null)
    setMsgMode('benefit')
    setMessage(messageFor(j.result, j.customerName, 'benefit'))
    setAppeal(null)
    setAppealFiles([])
    setRejection('')
    setResultTab('money')
    setPhase('result')
    // 백그라운드에서 자동 보관된 웹 약관·고객 기록이 생겼을 수 있으니 갱신
    void listPolicyTerms().then((r) => {
      setTerms(r.items)
      setTermsLoadErr(!r.ok)
    })
    if (j.customerId)
      void listClaimAnalyses(j.customerId).then((r) => {
        setPast(r.items)
        setPastLoadErr(!r.ok)
      })
  }

  // 페이지 재진입 복원: 안 본 완료 결과가 있으면 자동으로 열고, 진행 중이면 진행 화면으로
  useEffect(() => {
    const js = getClaimJobs()
    const unseen = [...js].reverse().find((j) => j.status === 'done' && !j.seen)
    if (unseen) {
      openJob(unseen.id)
      return
    }
    const active = js.find((j) => j.status === 'running' || j.status === 'queued')
    if (active) {
      setViewJobId(active.id)
      setPhase('analyzing')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 지켜보던 작업이 끝나면 자동 전환 (완료 → 결과, 실패 → 업로드로 복귀해 작업 목록에 사유 표시)
  useEffect(() => {
    if (phase !== 'analyzing') return
    if (!viewJob) {
      setPhase('upload')
      return
    }
    if (viewJob.status === 'done') openJob(viewJob.id)
    else if (viewJob.status === 'error') setPhase('upload')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, jobs])

  /** 분석 시작 — 백그라운드 큐에 등록. 앞 작업이 진행 중이면 대기열에 쌓인다. */
  const startAnalysis = (): void => {
    if (files.length === 0 || sizeIssues.length > 0) return
    const job = enqueueClaimJob({
      files,
      customer: customer
        ? { id: customer.id, name: customer.name }
        : (manualName.trim() || customerQuery.trim())
          ? { id: null, name: (manualName.trim() || customerQuery.trim()).slice(0, 30) }
          : null,
      policyTerms: terms.map((t) => ({ id: t.id, insurer: t.insurer, summary: t.summary, filePath: t.filePath })),
      forcedTermIds,
      coverageFileKeys: coverageKeysOf(files)
    })
    // 분석 작업에 원본 File[] 을 넘긴 뒤 공용 저장소의 첨부 목록은 비운다(서류는 메모리 전용).
    clearClaimAttachedFiles()
    setForcedTermIds([])
    setPastResult(null)
    setAppeal(null)
    setAppealFiles([])
    setRejection('')
    setResultTab('money')
    setViewJobId(job.id)
    // 대기열에 쌓였다면(앞 작업 진행 중) 업로드 화면에 남아 다음 건을 계속 올릴 수 있다
    setPhase(job.status === 'running' ? 'analyzing' : 'upload')
  }

  /** 실패한 작업 재시도 — 같은 서류·고객·약관으로 다시 큐에 등록. */
  const retryJob = (j: ClaimJob): void => {
    removeClaimJob(j.id)
    const nj = enqueueClaimJob({
      files: j.files,
      customer: j.customerName ? { id: j.customerId, name: j.customerName } : null,
      policyTerms: j.policyTerms,
      forcedTermIds: j.forcedTermIds,
      // 결과 화면에서 "보장분석·증권"으로 다시 표시했으면 그 표시대로 읽는다
      coverageFileKeys: coverageKeysOf(j.files)
    })
    setViewJobId(nj.id)
    setPastResult(null)
    setPhase(nj.status === 'running' ? 'analyzing' : 'upload')
  }

  const loadPast = (item: SavedClaimAnalysis): void => {
    setPastResult(item.result)
    setViewJobId(null)
    setMsgMode('benefit')
    setMessage(messageFor(item.result, customers.find((c) => c.id === item.customerId)?.name, 'benefit'))
    setAppeal(null)
    setAppealFiles([])
    setRejection('')
    setResultTab('money')
    setPhase('result')
    setPastOpen(false)
  }

  const runAppeal = async (): Promise<void> => {
    if (!result) return
    setAppealLoading(true)
    setAppealError('')
    setAppeal(null)
    const res = await generateAppeal({ result, rejection, files: appealFiles })
    setAppealLoading(false)
    if (!res.ok || !res.appeal) {
      setAppealError(res.error ?? '요청서 생성에 실패했습니다.')
      return
    }
    setAppeal(res.appeal)
    setAppealFiles([])
  }

  const reset = (): void => {
    setPhase('upload')
    setResultTab('money')
    clearClaimAttachedFiles()
    setPastResult(null)
    setViewJobId(null)
    setAppeal(null)
    setAppealFiles([])
    setRejection('')
  }

  const stepNow = phase === 'upload' ? 1 : phase === 'analyzing' ? 2 : 3

  // 표시할 결과·부가 정보는 보고 있는 작업(또는 지난 분석)에서 파생
  const baseResult = viewJob?.result ?? pastResult
  // '판례까지 정밀 대조' 결과 — 지금 보는 결과에만 덮어 보여 준다(다른 결과를 열면 원래대로)
  const [reviewOverride, setReviewOverride] = useState<{ base: ClaimExpertResult; next: ClaimExpertResult } | null>(null)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [reviewMsg, setReviewMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const result = reviewOverride && reviewOverride.base === baseResult ? reviewOverride.next : baseResult
  const runDeepReview = async (): Promise<void> => {
    if (!baseResult || reviewBusy) return
    setReviewBusy(true)
    setReviewMsg(null)
    const res = await deepReviewClaim(result ?? baseResult)
    setReviewBusy(false)
    if (!res.ok || !res.result) return setReviewMsg({ ok: false, text: res.error ?? '판례 대조에 실패했습니다. 다시 시도해 주세요.' })
    setReviewOverride({ base: baseResult, next: res.result })
    if (msgMode === 'benefit') setMessage(messageFor(res.result, viewJob?.customerName ?? faxCustomer?.name ?? manualName, 'benefit'))
    const o = res.outcome
    setReviewMsg({
      ok: true,
      text: `판례 대조 완료 — 올라간 담보 ${o?.upgraded ?? 0}건 · 내려간 담보 ${o?.downgraded ?? 0}건 · 찾은 사례 ${o?.citations.length ?? 0}건${res.saved ? ` (새 사례 ${res.saved}건을 '승인 대기'로 저장)` : ''}`
    })
  }
  const usedTermIds = viewJob?.usedTermIds ?? []
  const autoSavedTerms = viewJob?.autoSavedTermLabels ?? []
  /** 가입 내역(보장분석·증권)에서 읽은 회사·담보 수 — 결과 맨 위 한 줄 요약용 */
  const coverageRead = useMemo(() => coverageDocSummary(result?.docs ?? []), [result])
  const disabled = jobs.some((j) => j.status === 'error' && j.disabled)
  const hasRunning = jobs.some((j) => j.status === 'running')
  // 팩스 패널은 실제 File 객체가 필요 — 작업에 보관된 원본을 넘긴다 (지난 분석은 서류 없음)
  const faxFiles = viewJob?.files ?? []
  const faxCustomer = viewJob ? (customers.find((c) => c.id === viewJob.customerId) ?? null) : customer

  // 결과 화면 파생 값 — 상단 요약 카드 1장 + 4탭 배지
  const tierView = useMemo(() => tierTotals(result?.companies ?? []), [result])
  /** 가입 내역 없이 병원 서류만 올린 결과 — 회사별 카드 대신 '받을 수 있는 보험금 종류'를 보여 준다 */
  const guideOnly = Boolean(result?.claimGuide) && (result?.companies.length ?? 0) === 0
  const possibleClaims = guideOnly ? (result?.claimGuide?.possibleClaims ?? []) : []
  /** 판례까지 정밀 대조를 돌릴 수 있는 결과인지 (기존 조건 그대로) */
  const canDeepReview = Boolean(
    result && result.companies.length > 0 && (result.excluded.length > 0 || result.companies.some((c) => c.items.some((it) => it.tier === 'arguable')))
  )
  const riskCheckCount = result?.riskChecks?.length ?? 0
  const cautionTabCount = riskCheckCount + (result?.cautions.length ?? 0)
  const docsTabCount = (result?.docs.length ?? 0) + (result?.excluded?.length ?? 0)
  const moneyTabCount = (result?.companies.length ?? 0) + (result?.hiddenClaims.length ?? 0) + possibleClaims.length
  const resultTabs: { key: ResultTab; label: string; count: number }[] = [
    { key: 'money', label: '① 받을 돈', count: moneyTabCount },
    { key: 'caution', label: '② 주의·판례', count: cautionTabCount },
    { key: 'send', label: '③ 보내기·팩스', count: 0 },
    { key: 'docs', label: '④ 서류·이의', count: docsTabCount }
  ]

  /**
   * [이 결과로 청구서 만들기 →] · [③ 청구서에서 PDF 만들기 →] — 고객·보험사·판독된 진료일/진단명/서류(files)를 공용 저장소에 넣고
   * ③ 보험금 청구(claim-form) Step 4(동의·서명·최종 PDF)로 바로 이동한다.
   * selectedInsurers 를 넘기면 담보별 추천 카드에서 고른 보험사만 반영한다.
   */
  const makeClaimFromResult = (selectedInsurers?: string[]): void => {
    if (!result) return
    const cust = faxCustomer
    applyAssistantResultToWorkspace({
      customer: cust
        ? { name: cust.name, phone: cust.phone ?? null, birthDate: cust.birthDate ?? null, rrn: cust.rrn ?? null }
        : null,
      manualName: viewJob?.customerName ?? manualName ?? '',
      result,
      files: faxFiles,
      selectedInsurers: selectedInsurers ?? null
    })
    requestClaimFormTab(4)
    navigate({ name: 'claim-form' })
  }

  return (
    <div className="w-full space-y-4">
      <InsuranceHubBar current="claim-assistant" />
      {/* ── 제목 + 단계 칩 한 줄 (2027-01 새 디자인 — ③ 보험금 청구와 같은 머리 카드) ── */}
      <div className="flex flex-wrap items-center gap-3 rounded-[22px] border border-[#e2e8f0] bg-white px-4 py-3.5 text-[#0e1e3a] sm:px-5">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#e8f3ff]">
          <Sparkles className="h-5 w-5 text-[#2272eb]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[19px] font-extrabold leading-tight text-[#0e1e3a]">보험금 청구비서</h1>
            {result && phase === 'result' ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#d1fae5] px-2 py-0.5 text-[11.5px] font-bold text-[#065f46]">
                <BadgeCheck className="h-3 w-3" /> 분석 완료
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-[12.5px] text-[#64748b]">병원 서류 + 보장분석표를 올리면 어느 회사에 얼마 청구할지 알려 드립니다</p>
        </div>
        <ol className="flex w-full flex-wrap gap-1.5 lg:w-auto" aria-label="청구비서 3단계" data-testid="claim-assistant-steps">
          {[
            { n: 1, label: '서류 올리기' },
            { n: 2, label: 'AI 계산' },
            { n: 3, label: '결과·서류' }
          ].map((st) => {
            const done = stepNow > st.n
            const active = stepNow === st.n
            return (
              <li
                key={st.n}
                aria-current={active ? 'step' : undefined}
                className={[
                  'inline-flex min-h-[34px] items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-[12.5px] font-extrabold sm:min-h-[36px] sm:gap-1.5 sm:px-3 sm:text-[13px]',
                  active ? 'bg-[#2272eb] text-white' : done ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#f1f5f9] text-[#475569]'
                ].join(' ')}
              >
                <span
                  className={[
                    'flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-black',
                    active ? 'bg-white text-[#2272eb]' : done ? 'bg-[#059669] text-white' : 'bg-white text-[#64748b]'
                  ].join(' ')}
                >
                  {done ? <Check className="h-3 w-3" strokeWidth={3} /> : st.n}
                </span>
                {st.label}
              </li>
            )
          })}
        </ol>
      </div>

      {/* ── 분석 작업 현황 — 다른 화면으로 이동해도 계속 진행 ─────── */}
      {jobs.length > 0 ? (
        <div className="rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a] p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
            <h2 className="flex items-center gap-1.5 text-[13px] font-extrabold text-[#0e1e3a]">
              {hasRunning ? <Loader2 className="h-4 w-4 animate-spin text-[#1b64da]" /> : <ShieldCheck className="h-4 w-4 text-[#1b64da]" />}
              분석 작업 {jobs.length}건
            </h2>
            <span className="text-[11px] text-[#64748b]">다른 화면으로 이동해도 계속 진행 · 완료되면 우하단 알림</span>
          </div>
          <div className="space-y-1.5">
            {[...jobs].reverse().map((j) => (
              <div key={j.id} className="flex items-center gap-2.5 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2">
                <span className="mt-0.5 shrink-0">
                  {j.status === 'running' ? (
                    <Loader2 className="h-4 w-4 animate-spin text-[#1b64da]" />
                  ) : j.status === 'queued' ? (
                    <Hourglass className="h-4 w-4 text-amber-500" />
                  ) : j.status === 'done' ? (
                    <BadgeCheck className="h-4 w-4 text-emerald-500" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-rose-500" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[12px] font-bold text-[#0e1e3a]">{j.label}</span>
                    <span
                      className={[
                        'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold',
                        j.status === 'running'
                          ? 'bg-[#e8f3ff] text-[#1b64da]'
                          : j.status === 'queued'
                            ? 'bg-amber-50 text-amber-600'
                            : j.status === 'done'
                              ? 'bg-emerald-50 text-emerald-600'
                              : 'bg-rose-50 text-rose-600'
                      ].join(' ')}
                    >
                      {j.status === 'running'
                        ? `분석중 ${claimProgressPct(j.progress)}%`
                        : j.status === 'queued'
                          ? '대기'
                          : j.status === 'done'
                            ? '완료'
                            : '실패'}
                    </span>
                  </div>
                  {j.status === 'running' ? (
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#f1f5f9]">
                      <div
                        className="h-full rounded-full bg-[#2272eb] transition-all duration-700"
                        style={{ width: `${claimProgressPct(j.progress)}%` }}
                      />
                    </div>
                  ) : j.status === 'error' ? (
                    <div className="mt-0.5 truncate text-[11px] text-rose-600">{j.error}</div>
                  ) : j.status === 'done' && j.result ? (
                    <div className="mt-0.5 text-[11px] text-[#64748b]">
                      예상 <b className="text-[#1b64da]">{won(j.result.grandTotal)}</b>
                      {j.customerId ? (
                        <span className="ml-1.5">
                          · 고객 기록{' '}
                          {j.saveState === 'saved' ? '저장됨' : j.saveState === 'saving' ? '저장 중…' : j.saveState === 'failed' ? '저장 실패' : ''}
                        </span>
                      ) : null}
                    </div>
                  ) : (
                    <div className="mt-0.5 text-[11px] text-[#64748b]">앞 작업이 끝나면 자동으로 시작됩니다</div>
                  )}
                </div>
                {j.status === 'done' ? (
                  <button
                    type="button"
                    onClick={() => openJob(j.id)}
                    className="shrink-0 rounded-lg bg-[#2272eb] px-2.5 py-1.5 text-[11px] font-bold text-white hover:brightness-125"
                  >
                    결과 보기
                  </button>
                ) : null}
                {j.status === 'error' ? (
                  <button
                    type="button"
                    onClick={() => retryJob(j)}
                    className="shrink-0 rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#334155] hover:bg-[#f8fafc]"
                  >
                    재시도
                  </button>
                ) : null}
                {j.status !== 'running' ? (
                  <button
                    type="button"
                    aria-label="작업 삭제"
                    onClick={() => {
                      if (viewJobId === j.id) reset()
                      removeClaimJob(j.id)
                    }}
                    className="shrink-0 rounded p-1 text-[#475569] hover:text-rose-600"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* ── 1단계: 업로드 ────────────────────────────────────────── */}
      {phase === 'upload' ? (
        <>
          {disabled ? (
            <div className="flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-[13px] leading-6 text-sky-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Claude 분석 키(ANTHROPIC_API_KEY)가 아직 서버에 설정되지 않았습니다. 관리자(대표님)가 Supabase → Edge
                Functions → Secrets에 키를 추가하면 즉시 사용할 수 있습니다.
              </span>
            </div>
          ) : null}

          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5" data-testid="claim-assistant-upload">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UploadCloud className="h-4 w-4 text-[#1b64da]" />
                <h2 className="text-[16px] font-extrabold text-[#0e1e3a]">① 병원 서류와 보장분석표를 같이 올리기</h2>
              </div>
              <span className="text-[11.5px] font-semibold text-[#64748b]">개수 제한 없음</span>
            </div>

            {/* 고객 선택 — 이미 골라져 있으면 한 줄 칩, 아니면 접힌 상자(선택 사항) */}
            {customer ? (
              <div className="mb-3 flex items-center justify-between rounded-xl border border-[#b3d4ff] bg-[#f5f9ff] px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#2272eb] text-[12px] font-bold text-white">
                    {customer.name.slice(0, 1)}
                  </span>
                  <div>
                    <div className="text-[13px] font-bold text-[#0e1e3a]">{customer.name}</div>
                    <div className="text-[11px] text-[#64748b]"><PhoneLink phone={customer.phone} /> · 결과가 고객 기록에 자동 저장됩니다</div>
                  </div>
                </div>
                <button type="button" onClick={() => setHubCustomer(null)} className="rounded p-1 text-[#475569] hover:text-rose-600" aria-label="고객 해제">
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : manualName ? (
              <div className="mb-3 flex items-center justify-between rounded-xl border border-[#fde68a] bg-[#fffbeb] px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[#b45309] text-[12px] font-bold text-white">{manualName.slice(0, 1)}</span>
                  <div>
                    <div className="text-[13px] font-bold text-[#0e1e3a]">{manualName}</div>
                    <div className="text-[11px] text-[#92400e]">고객 목록에 없는 이름 · 분석만 하고 고객 기록에는 저장 안 함</div>
                  </div>
                </div>
                <button type="button" onClick={() => setManualName('')} className="rounded p-1 text-[#475569] hover:text-rose-600" aria-label="이름 지우기">
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <details className="mb-3 rounded-xl border border-[#e2e8f0] bg-[#f8fafc]" data-testid="assistant-customer-details">
                <summary className="cursor-pointer px-3 py-2 text-[12.5px] font-bold text-[#334155] [&::-webkit-details-marker]:hidden">
                  고객 선택 <span className="font-semibold text-[#64748b]">(선택 — 고르면 결과가 고객 기록에 자동 저장 · 건너뛰어도 됩니다)</span>
                </summary>
                <div className="relative border-t border-[#e2e8f0] bg-white px-3 py-3">
                  <div ref={pickerRef}>
                    <div className="flex items-center gap-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2">
                      <Search className="h-4 w-4 text-[#64748b]" />
                      <input
                        value={customerQuery}
                        onChange={(e) => {
                          setCustomerQuery(e.target.value)
                          setPickerOpen(true)
                        }}
                        onFocus={() => setPickerOpen(true)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && customerQuery.trim() && filteredCustomers.length === 0) {
                            setManualName(customerQuery.trim())
                            setCustomerQuery('')
                            setPickerOpen(false)
                          }
                        }}
                        placeholder="고객 이름 입력 — 목록에 없어도 됩니다"
                        className="w-full bg-transparent text-[13px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8]"
                      />
                    </div>
                    {custLoadErr ? (
                      <p className="mt-1 text-[11px] text-rose-600">고객 목록을 불러오지 못했습니다 — 이름만 적고 진행할 수 있습니다.</p>
                    ) : null}
                    {customerQuery.trim() ? (
                      <button
                        type="button"
                        onClick={() => {
                          setManualName(customerQuery.trim())
                          setCustomerQuery('')
                          setPickerOpen(false)
                        }}
                        className="mt-1.5 w-full rounded-xl border border-dashed border-[#cbd5e1] bg-white px-3 py-2 text-left text-[12.5px] font-bold text-[#0e1e3a] hover:bg-[#f8fafc]"
                      >
                        ‘{customerQuery.trim()}’ 이름으로 진행 <span className="font-semibold text-[#64748b]">(고객 목록에 없어도 됨)</span>
                      </button>
                    ) : null}
                    {pickerOpen && filteredCustomers.length > 0 ? (
                      <div className="absolute left-0 right-0 z-10 mt-1 overflow-hidden rounded-xl border border-[#e2e8f0] bg-white shadow-lg">
                        {filteredCustomers.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => {
                              setHubCustomer(c)
                              setPickerOpen(false)
                              setCustomerQuery('')
                            }}
                            className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-[#f8fafc]"
                          >
                            <User className="h-3.5 w-3.5 text-[#475569]" />
                            <span className="text-[13px] font-medium text-[#1e293b]">{c.name}</span>
                            <span className="text-[11px] text-[#64748b]">{c.phone ?? ''}</span>
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setPickerOpen(false)}
                          className="w-full border-t border-[#e2e8f0] px-3 py-1.5 text-center text-[11px] text-[#64748b] hover:bg-[#f8fafc]"
                        >
                          닫기
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </details>
            )}

            {/* 드롭존 — 첫 화면에 바로 */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click()
              }}
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
              data-testid="claim-assistant-dropzone"
              className={[
                'flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed px-5 py-8 text-center transition',
                dragOver ? 'border-[#2272eb] bg-[#e8f3ff]' : 'border-[#93c5fd] bg-[#f5f9ff] hover:border-[#2272eb] hover:bg-[#e8f3ff]'
              ].join(' ')}
            >
              <UploadCloud className={['h-10 w-10', dragOver ? 'text-[#1b64da]' : 'text-[#2272eb]'].join(' ')} />
              <div className="text-[15px] font-extrabold text-[#0e1e3a]">
                서류를 여기로 끌어다 놓거나 <span className="text-[#1b64da]">클릭해서 선택</span>
              </div>
              <div className="text-[12px] leading-5 text-[#475569]">
                <b className="text-[#0e1e3a]">병원 서류</b> 진단서 · 입퇴원/수술확인서 · 진료비영수증
                <br />
                <b className="text-[#0e1e3a]">가입 내역</b> KB 보장분석표 · 증권 <span className="text-[#64748b]">(있어야 어느 회사에 청구할지 알 수 있습니다)</span>
                <br />
                <span className="text-[#64748b]">PDF·사진 · 사진은 자동 압축 · PDF는 파일당 8MB</span>
              </div>
            </div>
            <input ref={fileInputRef} type="file" accept="application/pdf,image/*" multiple onChange={onPick} className="hidden" />

            {/* 파일 목록 — 한 줄에 하나, 병원 서류인지 보장분석·증권인지 표시(누르면 바뀜) */}
            {files.length > 0 ? (
              <div className="mt-3 space-y-2">
                <div className="flex items-center justify-between text-[12px] font-medium text-[#475569]">
                  <span>
                    병원 서류 <b className="text-[#0e1e3a]">{files.length - coverageCount}개</b> · 보장분석·증권{' '}
                    <b className="text-[#0e1e3a]">{coverageCount}개</b> <span className="text-[#64748b]">· {totalMb}MB</span>
                  </span>
                  <button type="button" onClick={() => clearClaimAttachedFiles()} className="text-[#475569] hover:text-[#be123c]">
                    모두 지우기
                  </button>
                </div>
                <FileKindList files={files} kindOf={kindOf} onSetKind={setKind} onRemove={(i) => removeClaimAttachedFile(i)} />
                {coverageCount === 0 ? (
                  <p className="flex items-start gap-1.5 rounded-lg bg-[#fef3c7] px-3 py-2 text-[12px] font-semibold leading-5 text-[#92400e]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      파일 이름만으로는 보장분석표·증권을 찾지 못했습니다. 올린 파일 중에 있으면 오른쪽에서 <b>‘보장분석·증권’</b>을 눌러 주세요.
                      안 눌러도 내용을 보고 찾지만, 눌러 두면 확실합니다. 없으면 <b>어느 회사에 청구할지는 알 수 없습니다.</b>
                    </span>
                  </p>
                ) : null}
              </div>
            ) : null}

            {sizeIssues.length > 0 ? (
              <div className="mt-3 rounded-lg border border-[#fda4af] bg-[#fff1f2] px-3 py-2 text-[12px] leading-5 text-[#be123c]">
                {sizeIssues[0]}
              </div>
            ) : null}

            {/* 큰 AI 계산 시작 버튼 — 스크롤 없이 바로 */}
            <button
              type="button"
              onClick={startAnalysis}
              disabled={files.length === 0 || sizeIssues.length > 0}
              data-testid="claim-assistant-start"
              className={[
                'mt-4 inline-flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl px-4 py-4 text-[16px] font-extrabold transition',
                files.length > 0 && sizeIssues.length === 0
                  ? 'bg-[#2272eb] text-white shadow-[0_2px_10px_rgba(34,114,235,0.25)] hover:brightness-110'
                  : 'cursor-not-allowed bg-[#e2e8f0] text-[#64748b]'
              ].join(' ')}
            >
              <Sparkles className="h-5 w-5" />
              {files.length > 0 ? `② AI 계산 시작 (서류 ${files.length}개)` : '② AI 계산 시작 (서류를 먼저 올려주세요)'}
            </button>
            <p className="mt-2 text-[11px] leading-5 text-[#64748b]">
              서류는 분석 후 즉시 폐기되며 서버에 저장되지 않습니다. 결과는 AI 손해사정 추정이며 실제 지급은 보험사 심사에
              따라 달라질 수 있습니다.
            </p>

          </div>

          {/* 오른쪽 칸 — 무엇을 올릴지 체크 + 접이식 보조 블록(열면 기존 기능 그대로) */}
          <div className="min-w-0 space-y-3 lg:sticky lg:top-4">
            <UploadChecklist hospitalCount={files.length - coverageCount} coverageCount={coverageCount} />
          <div className="space-y-2" data-testid="claim-assistant-upload-more">
            {/* 약관 보관함 · 지난 분석 이력 */}
            <details className="group rounded-2xl border border-[#e2e8f0] bg-white" data-testid="assistant-advanced-details">
              <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-[12.5px] font-bold text-[#1e293b] [&::-webkit-details-marker]:hidden">
                <span>
                  <Gem className="mr-1 inline h-3.5 w-3.5 text-[#1b64da]" /> 약관 보관함 {terms.length}개 · 지난 분석 이력
                  <span className="font-semibold text-[#64748b]"> (고급 — 등록해 두면 분석이 빠르고 정확해집니다)</span>
                </span>
                <ChevronDown className="h-4 w-4 shrink-0 text-[#64748b] transition group-open:rotate-180" />
              </summary>
              <div className="border-t border-[#e2e8f0] bg-white px-4 py-3">
                {termsLoadErr ? (
                  <p className="mb-2 text-[11px] text-rose-600">약관 보관함을 불러오지 못했습니다 — 새로고침 후 다시 확인해 주세요.</p>
                ) : null}
                {terms.length > 0 ? (
                  <div className="mb-3 flex flex-wrap gap-1.5">
                    {terms.map((t) => {
                      const forced = forcedTermIds.includes(t.id)
                      return (
                        <span key={t.id} className={['inline-flex items-center overflow-hidden rounded-full border text-[11px]', forced ? 'border-[#6ee7b7] bg-[#ecfdf5]' : 'border-[#e2e8f0] bg-white'].join(' ')}>
                          <button
                            type="button"
                            title="클릭하면 이번 분석에 강제 포함"
                            onClick={() => setForcedTermIds((prev) => (forced ? prev.filter((x) => x !== t.id) : [...prev, t.id]))}
                            className={['px-2.5 py-1 font-semibold', forced ? 'text-[#047857]' : 'text-[#334155]'].join(' ')}
                          >
                            {forced ? '✓ ' : ''}{t.insurer} · {t.productName}
                          </button>
                          {t.summary.source === 'web' ? (
                            <span title="웹에서 모은 요약 — 약관 원문이 아니어서 보험금 발굴 계산에는 쓰지 않습니다" className="px-1.5 py-1 text-[10px] font-bold text-[#b45309]">
                              웹 참고
                            </span>
                          ) : t.summary.structured ? (
                            <span title="면책·감액·지급비율까지 읽은 약관 — 보험금 발굴 계산에 사용" className="px-1.5 py-1 text-[10px] font-bold text-[#047857]">
                              계산용
                            </span>
                          ) : (
                            <button
                              type="button"
                              title="면책·감액·지급비율까지 다시 읽기 (보험금 발굴 계산용)"
                              disabled={!!restructuring}
                              onClick={() => void restructure(t)}
                              className="px-1.5 py-1 text-[10px] font-bold text-[#1b64da] hover:underline disabled:opacity-50"
                            >
                              {restructuring === t.id ? '읽는 중…' : '다시 읽기'}
                            </button>
                          )}
                          <button type="button" aria-label="약관 삭제" onClick={() => void removeTerm(t)} className="px-1.5 py-1 text-[#475569] hover:text-rose-600">
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      )
                    })}
                  </div>
                ) : (
                  <p className="mb-3 text-[11px] text-[#64748b]">아직 등록된 약관이 없습니다. 자주 다루는 상품 약관을 등록해 두면 분석이 훨씬 빨라집니다.</p>
                )}
                <FileDropZone
                  accept="application/pdf,image/*"
                  multiple={false}
                  disabled={regBusy || !regInsurer.trim() || !regProduct.trim()}
                  dropLabel="놓으면 약관으로 등록됩니다"
                  onFiles={(fs) => void registerTerms(fs[0] ?? null)}
                >
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
                    <input value={regInsurer} onChange={(e) => setRegInsurer(e.target.value)} placeholder="보험사 (예: 삼성화재)" className="rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8]" />
                    <input value={regProduct} onChange={(e) => setRegProduct(e.target.value)} placeholder="상품명 (예: 마이헬스파트너)" className="rounded-lg border border-[#e2e8f0] bg-white px-2.5 py-1.5 text-[12px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8]" />
                    <button
                      type="button"
                      disabled={regBusy || !regInsurer.trim() || !regProduct.trim()}
                      onClick={() => termsFileRef.current?.click()}
                      className={['inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-bold', regBusy || !regInsurer.trim() || !regProduct.trim() ? 'cursor-not-allowed bg-[#e2e8f0] text-[#64748b]' : 'bg-[#2272eb] text-white hover:brightness-110'].join(' ')}
                    >
                      {regBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />} 약관 PDF 등록
                    </button>
                  </div>
                </FileDropZone>
                <input ref={termsFileRef} type="file" accept="application/pdf,image/*" className="hidden" onChange={(e) => { void registerTerms(e.target.files?.[0] ?? null); e.target.value = '' }} />
                {regMsg ? <p className="mt-2 text-[11px] font-medium text-[#475569]">{regMsg}</p> : null}

                {/* 지난 분석 이력 */}
                {pastLoadErr ? (
                  <p className="mt-3 text-[11px] text-rose-600">지난 분석 이력을 불러오지 못했습니다 — 새로고침 후 다시 확인해 주세요.</p>
                ) : null}
                {customer && past.length > 0 ? (
                  <div className="mt-3 rounded-xl border border-[#e2e8f0] bg-[#f8fafc]">
                    <button
                      type="button"
                      onClick={() => setPastOpen((v) => !v)}
                      className="flex w-full items-center justify-between px-3 py-2 text-[12px] font-semibold text-[#334155]"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <History className="h-3.5 w-3.5 text-[#1b64da]" /> 이 고객의 지난 분석 {past.length}건
                      </span>
                      {pastOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    </button>
                    {pastOpen
                      ? past.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => loadPast(p)}
                            className="flex w-full items-center justify-between border-t border-[#e2e8f0] px-3 py-2 text-left hover:bg-white"
                          >
                            <span className="text-[12px] text-[#334155]">{new Date(p.createdAt).toLocaleDateString('ko-KR')} 분석</span>
                            <span className="text-[12px] font-bold text-[#1b64da]">{won(p.result?.grandTotal ?? 0)}</span>
                          </button>
                        ))
                      : null}
                  </div>
                ) : null}
              </div>
            </details>

            {/* 판례·분쟁조정 자료 승인 — 대표·관리자만 (컴포넌트 자체가 접이식 details) */}
            {session.role === 'owner' || session.role === 'admin' ? <ClaimPrecedentPanel /> : null}

            {/* 팩스 사용량 — 평소엔 접어 둔다 */}
            <details className="group rounded-2xl border border-[#e2e8f0] bg-white" data-testid="assistant-fax-usage-details">
              <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-[12.5px] font-bold text-[#1e293b] [&::-webkit-details-marker]:hidden">
                <span>
                  <Receipt className="mr-1 inline h-3.5 w-3.5 text-[#1b64da]" /> 팩스 사용량
                  <span className="font-semibold text-[#64748b]"> (이번 달 자동청구 팩스 장수·사용료)</span>
                </span>
                <ChevronDown className="h-4 w-4 shrink-0 text-[#64748b] transition group-open:rotate-180" />
              </summary>
              <div className="border-t border-[#e2e8f0] bg-white p-3">
                <FaxUsageCard />
              </div>
            </details>
          </div>
          </div>
          </div>
        </>
      ) : null}

      {/* ── 2단계: 분석 진행 ─────────────────────────────────────── */}
      {phase === 'analyzing' && viewJob ? (
        <AnalyzingPanel progress={viewJob.progress} fileCount={viewJob.files.length} onBackground={() => setPhase('upload')} />
      ) : null}

      {/* ── 3단계: 결과 ──────────────────────────────────────────── */}
      {phase === 'result' && result ? (
        <>
          {/* 저장 상태 + 새 분석 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[12px] text-[#64748b]">
              {viewJob?.customerId ? (
                viewJob.saveState === 'saved' ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-600">
                    <BadgeCheck className="h-3.5 w-3.5" /> {viewJob.customerName} 고객 기록에 저장됨
                  </span>
                ) : viewJob.saveState === 'saving' ? (
                  <span className="inline-flex items-center gap-1">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> 고객 기록에 저장 중…
                  </span>
                ) : viewJob.saveState === 'failed' ? (
                  <span className="text-rose-600">고객 기록 저장 실패 (결과는 그대로 사용 가능)</span>
                ) : (
                  <span>{viewJob.customerName} 고객의 분석</span>
                )
              ) : viewJob?.customerName ? (
                <span>{viewJob.customerName} — 고객 목록에 없는 이름이라 고객 기록에는 저장하지 않았습니다.</span>
              ) : viewJob ? (
                <span>고객 미선택 — 저장되지 않는 1회성 분석입니다.</span>
              ) : customer ? (
                <span>{customer.name} 고객의 지난 분석</span>
              ) : (
                <span>지난 분석</span>
              )}
            </div>
            <button
              type="button"
              onClick={reset}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-[#e2e8f0] bg-white px-3 py-2 text-[13px] font-semibold text-[#334155] hover:bg-[#f8fafc]"
            >
              <RotateCcw className="h-3.5 w-3.5" /> 새 분석
            </button>
          </div>

          {/* 상단 핵심 요약 카드 1장 — 확실/청구해 볼 만함/최대 합계 + [판례까지 정밀 대조] */}
          <div className="overflow-hidden rounded-[22px] bg-[#2272eb]" data-testid="claim-summary-card">
            <div className="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4 sm:px-6">
              <div className="pointer-events-none absolute -right-10 -top-16 h-40 w-40 rounded-full bg-white/10 blur-2xl" />
              {guideOnly ? (
                <div className="min-w-0">
                  <div className="text-[11.5px] font-semibold text-white/85">가입 내역 없이 병원 서류만 본 결과</div>
                  <div className="text-[20px] font-black leading-tight text-white sm:text-[22px]">받을 수 있는 보험금 종류 {possibleClaims.length}가지</div>
                  <div className="mt-0.5 text-[12px] text-white/85">어느 회사에 청구할지는 보장분석표나 증권이 있어야 알 수 있습니다.</div>
                </div>
              ) : tierView.arguable > 0 ? (
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <div>
                    <div className="text-[11px] font-semibold tracking-widest text-white/85">확실히 받는 보험금</div>
                    <div className="text-[26px] font-black leading-tight text-white sm:text-[30px]">{won(tierView.sure)}</div>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-[12.5px] font-semibold text-white/90">
                    <span>청구해 볼 만함 <b className="text-[15px] font-black text-white">{won(tierView.arguable)}</b></span>
                    <span className="text-white/40">|</span>
                    <span>최대 합계 <b className="text-[15px] font-black text-white">{won(tierView.max)}</b></span>
                  </div>
                </div>
              ) : (
                <div>
                  <div className="text-[11px] font-semibold tracking-widest text-white/85">예상 총 보험금</div>
                  <div className="text-[26px] font-black leading-tight text-white sm:text-[30px]">{won(result.grandTotal)}</div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {!guideOnly ? (
                  <span className="text-[11.5px] font-medium text-white/85">
                    보험사 {result.companies.length}곳 · 담보 {result.companies.reduce((s, c) => s + c.items.length, 0)}건
                    {coverageRead.coverageCount > 0 ? ` · 가입 내역에서 ${coverageRead.insurers.length}개 회사 담보 ${coverageRead.coverageCount}개 확인` : ''}
                  </span>
                ) : null}
                {canDeepReview ? (
                  <button
                    type="button"
                    onClick={() => {
                      setResultTab('caution')
                      void runDeepReview()
                    }}
                    disabled={reviewBusy}
                    data-testid="claim-summary-deep-review"
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-white px-3.5 py-2 text-[12.5px] font-extrabold text-[#1b64da] shadow-[0_2px_8px_rgba(14,30,58,0.18)] hover:bg-[#f0f6ff] disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {reviewBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Scale className="h-3.5 w-3.5" />}
                    {reviewBusy ? '판례·분쟁조정 찾는 중…' : result.reviewed ? '판례까지 한 번 더 대조' : '판례까지 정밀 대조'}
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          {/* 결과 4탭 — ① 받을 돈 / ② 주의·판례 / ③ 보내기·팩스 / ④ 서류·이의 */}
          <div role="tablist" aria-label="청구비서 결과 보기" className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[#e2e8f0] bg-white p-1.5 sm:grid-cols-4" data-testid="claim-assistant-tabs">
            {resultTabs.map((tb) => {
              const active = resultTab === tb.key
              return (
                <button
                  key={tb.key}
                  type="button"
                  role="tab"
                  id={`claim-tab-${tb.key}`}
                  aria-selected={active}
                  aria-controls={`claim-panel-${tb.key}`}
                  onClick={() => setResultTab(tb.key)}
                  data-testid={`claim-assistant-tab-${tb.key}`}
                  className={[
                    'inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl px-2 text-[13px] font-extrabold transition',
                    active
                      ? 'bg-[#2272eb] text-white shadow-[0_2px_8px_rgba(34,114,235,0.28)]'
                      : 'bg-[#f8fafc] text-[#334155] hover:bg-[#e8f3ff] hover:text-[#1b64da]'
                  ].join(' ')}
                >
                  <span className="whitespace-nowrap">{tb.label}</span>
                  {tb.count > 0 ? (
                    <span
                      className={[
                        'inline-flex min-w-[20px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10.5px] font-black',
                        active ? 'bg-white/25 text-white' : 'bg-[#e8f3ff] text-[#1b64da]'
                      ].join(' ')}
                    >
                      {tb.count}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>

          {/* ① 받을 돈 — 회사별 카드 · 받을 수 있는 보험금 종류 · 숨은 청구 · 보조 안내 */}
          <div
            role="tabpanel"
            id="claim-panel-money"
            aria-labelledby="claim-tab-money"
            data-testid="claim-panel-money"
            className={['space-y-4', resultTab === 'money' ? '' : 'hidden'].join(' ')}
          >
            {/* 보장별 한눈에 — 입원비는 ①②③ 회사에 얼마, 수술비는 어디에 얼마 */}
            {result.companies.length > 0 ? <ClaimBenefitGlance result={result} /> : null}

            {/* 회사별 청구 카드 — 어디에·무엇을·얼마·어떤 서류로 + 그 회사 서류만 묶은 파일 만들기 */}
                      <ClaimCompanyCards result={result} files={faxFiles} customerName={viewJob?.customerName ?? faxCustomer?.name ?? manualName} />

            {/* 병원서류만 모드 — 청구 가능성 가이드 */}
                      {result.claimGuide && result.companies.length === 0 ? (
                        <>
                          {/* 보장분석을 올렸는데 안 읽혔을 때 — 파일을 다시 표시하고 바로 재분석 */}
                          {viewJob && viewJob.files.length > 0 ? (
                            <div className="rounded-2xl border border-[#fcd34d] bg-[#fffbeb] p-4 text-[#0e1e3a]" data-testid="claim-assistant-retag">
                              <h3 className="flex items-center gap-1.5 text-[14px] font-extrabold text-[#92400e]">
                                <AlertTriangle className="h-4 w-4" /> 보장분석표·증권을 올리셨나요?
                              </h3>
                              <p className="mt-1 text-[12.5px] leading-5 text-[#334155]">
                                올린 파일에서 가입 담보를 읽지 못했습니다. 아래에서 보장분석표·증권 파일에 <b>‘보장분석·증권’</b>을 누르고 다시 분석하면, 그 파일을
                                회사별로 나눠 읽습니다.
                              </p>
                              <div className="mt-2">
                                <FileKindList files={viewJob.files} kindOf={kindOf} onSetKind={setKind} />
                              </div>
                              <button
                                type="button"
                                onClick={() => retryJob(viewJob)}
                                disabled={!viewJob.files.some((f) => kindOf(f) === 'coverage')}
                                className="mt-3 inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#2272eb] px-4 py-2.5 text-[14px] font-extrabold text-white hover:brightness-110 disabled:cursor-not-allowed disabled:bg-[#e2e8f0] disabled:text-[#64748b]"
                              >
                                <RotateCcw className="h-4 w-4" /> 이 표시대로 다시 분석
                              </button>
                            </div>
                          ) : null}
                          <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]" data-testid="claim-guide-list">
                            <h3 className="flex items-center gap-1.5 text-[15px] font-extrabold text-[#0e1e3a]">
                              <Gem className="h-4 w-4 text-[#1b64da]" /> 받을 수 있는 보험금 종류 {result.claimGuide.possibleClaims.length}가지
                            </h3>
                            <p className="mt-1 text-[12px] leading-5 text-[#64748b]">어느 회사에 청구할지는 보장분석표나 증권이 있어야 알 수 있습니다.</p>
                            <div className="mt-3 space-y-2.5">
                              {result.claimGuide.possibleClaims.map((p, i) => (
                                <div key={i} className="rounded-2xl border border-[#e2e8f0] bg-[#f8fafc] p-3.5 text-[#0e1e3a]">
                                  <div className="flex items-center gap-2">
                                    <Gem className="h-4 w-4 shrink-0 text-[#1b64da]" />
                                    <span className="text-sm font-extrabold text-[#0e1e3a]">{p.type}</span>
                                  </div>
                                  <p className="mt-1.5 text-[13px] leading-6 text-[#1e293b]">{p.how}</p>
                                  {p.check ? (
                                    <div className="mt-2 flex items-start gap-2 rounded-lg bg-white px-3 py-2">
                                      <Search className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1b64da]" />
                                      <span className="text-[12px] leading-5 text-[#334155]">증권에서 확인: {p.check}</span>
                                    </div>
                                  ) : null}
                                </div>
                              ))}
                            </div>
                          </section>
                          {result.claimGuide.howToFind.length > 0 ? (
                            <div className="rounded-[22px] border border-[#b3d4ff] bg-[#f5f9ff] p-4 text-[#0e1e3a]">
                              <h3 className="mb-2 flex items-center gap-1.5 text-[13px] font-extrabold text-[#0e1e3a]">
                                <BadgeCheck className="h-4 w-4 text-[#1b64da]" /> 내 보험 가입내역 확인 방법
                              </h3>
                              <ul className="space-y-1 text-[13px] leading-6 text-[#1e293b]">
                                {result.claimGuide.howToFind.map((h, i) => (
                                  <li key={i}>· {h}</li>
                                ))}
                              </ul>
                              {result.claimGuide.nextStep ? (
                                <p className="mt-2 rounded-lg bg-white px-3 py-2 text-[12px] font-semibold text-[#1b64da]">→ {result.claimGuide.nextStep}</p>
                              ) : null}
                            </div>
                          ) : null}
                        </>
                      ) : null}

            {/* 숨은 청구 (소멸시효) */}
                      {result.hiddenClaims.length > 0 ? (
                        <div className="rounded-[22px] border border-[#b3d4ff] bg-[#f5f9ff] p-4 text-[#0e1e3a]">
                          <div className="mb-2 flex items-center gap-2">
                            <Gem className="h-4 w-4 text-[#1b64da]" />
                            <h3 className="text-sm font-extrabold text-[#0e1e3a]">놓치고 있던 보험금 — 소멸시효 3년 안에 청구하세요</h3>
                          </div>
                          <ul className="space-y-1.5">
                            {result.hiddenClaims.map((h, i) => (
                              <li key={i} className="flex items-start justify-between gap-3 text-[13px] leading-6 text-[#1e293b]">
                                <span>· {h.desc}</span>
                                {h.amount ? <b className="shrink-0 text-[#1b64da]">{won(h.amount)}</b> : null}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

            {/* 2차 감사 배지 — 담보 전수 재검사 통과 */}
                      {result.audited ? (
                        <div className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50/60 px-4 py-2.5">
                          <ShieldCheck className="h-4 w-4 text-emerald-600" />
                          <span className="text-[12px] font-bold text-emerald-700">
                            2차 감사 완료 — 담보 전수 대조·계산 재검산·놓친 청구 탐색을 한 번 더 거친 결과입니다.
                          </span>
                        </div>
                      ) : null}

            {/* 웹에서 확인한 약관 자동 보관 알림 */}
                      {autoSavedTerms.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-violet-200 bg-violet-50/60 px-4 py-2.5">
                          <Gem className="h-4 w-4 text-violet-600" />
                          <span className="text-[12px] font-bold text-violet-700">웹에서 확인한 약관 {autoSavedTerms.length}건을 보관함에 자동 저장 — 다음 분석부터 검색 없이 즉시 적용됩니다:</span>
                          {autoSavedTerms.map((label, i) => (
                            <span key={i} className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-violet-700">{label}</span>
                          ))}
                        </div>
                      ) : null}

            {/* 적용된 보관함 약관 */}
                      {usedTermIds.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-emerald-200 bg-emerald-50/60 px-4 py-2.5">
                          <BadgeCheck className="h-4 w-4 text-emerald-600" />
                          <span className="text-[12px] font-bold text-emerald-700">보관함 약관 자동 적용 {usedTermIds.length}건:</span>
                          {terms.filter((t) => usedTermIds.includes(t.id)).map((t) => (
                            <span key={t.id} className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-emerald-700">{t.insurer} · {t.productName}</span>
                          ))}
                        </div>
                      ) : null}
            {!guideOnly && result.companies.length === 0 && result.hiddenClaims.length === 0 ? (
              <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[12.5px] text-[#64748b]">
                이 결과에는 표시할 청구 항목이 없습니다. ④ 서류·이의 탭에서 받기 어려운 담보 사유를 확인해 보세요.
              </div>
            ) : null}
          </div>

          {/* ② 주의·판례 — 판례 정밀 대조 · 면책·감액·고지의무 점검 · 주의 포인트 · 참고 판례 */}
          <div
            role="tabpanel"
            id="claim-panel-caution"
            aria-labelledby="claim-tab-caution"
            data-testid="claim-panel-caution"
            className={['space-y-4', resultTab === 'caution' ? '' : 'hidden'].join(' ')}
          >
            {/* 판례까지 정밀 대조 — 청구해 볼 만함·어려움 담보만 판례·분쟁조정과 다시 대조 */}
                      {result.companies.length > 0 && (result.excluded.length > 0 || result.companies.some((c) => c.items.some((it) => it.tier === 'arguable'))) ? (
                        <div className="rounded-2xl border border-[#cfe3ff] bg-[#f5f9ff] p-4 text-[#0e1e3a]" data-testid="claim-deep-review">
                          <h3 className="flex items-center gap-1.5 text-[14px] font-extrabold text-[#0e1e3a]">
                            <Scale className="h-4 w-4 text-[#1b64da]" /> 판례까지 정밀 대조
                            {result.reviewed ? <span className="rounded-full bg-[#d1fae5] px-2 py-0.5 text-[11px] font-bold text-[#065f46]">대조 완료</span> : null}
                          </h3>
                          <p className="mt-1 text-[12.5px] leading-5 text-[#475569]">
                            ‘청구해 볼 만함’과 ‘받기 어려움’ 담보만 대법원 판례·금융분쟁조정 사례와 다시 대조합니다. 받을 수 있는 쪽으로 올릴 근거가 있으면 올리고,
                            새로 찾은 사례는 판례 자료에 <b>승인 대기</b>로 저장합니다. 1~2분 걸립니다.
                          </p>
                          <button
                            type="button"
                            onClick={() => void runDeepReview()}
                            disabled={reviewBusy}
                            className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#2272eb] px-4 py-2.5 text-[14px] font-extrabold text-white hover:bg-[#1b64da] disabled:cursor-not-allowed disabled:opacity-70"
                          >
                            {reviewBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scale className="h-4 w-4" />}
                            {reviewBusy ? '판례·분쟁조정 찾는 중…' : result.reviewed ? '한 번 더 대조' : '판례까지 정밀 대조'}
                          </button>
                          {reviewMsg ? (
                            <p className={['mt-2 rounded-lg px-3 py-2 text-[12.5px] font-semibold', reviewMsg.ok ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#ffe4e6] text-[#be123c]'].join(' ')}>{reviewMsg.text}</p>
                          ) : null}
                          {result.reviewCitations && result.reviewCitations.length > 0 ? (
                            <ul className="mt-2 space-y-1">
                              {result.reviewCitations.map((c, i) => (
                                <li key={i} className="text-[12.5px] leading-5 text-[#334155]">
                                  <span className={['mr-1 rounded px-1.5 py-0.5 text-[11px] font-bold', c.favorable ? 'bg-[#d1fae5] text-[#065f46]' : 'bg-[#ffe4e6] text-[#be123c]'].join(' ')}>
                                    {c.favorable ? '유리' : '불리'}
                                  </span>
                                  {c.sourceUrl ? (
                                    <a href={c.sourceUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-[#1957c2] underline underline-offset-2">{c.title}</a>
                                  ) : (
                                    <b>{c.title}</b>
                                  )}
                                  {c.caseNo ? <span className="ml-1 text-[#64748b]">({c.caseNo})</span> : null}
                                  <span className="ml-1 text-[11.5px] text-[#92400e]">· 원문 확인 전</span>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ) : null}

            {/* 면책·감액·고지의무 점검 — 설계사만 (고객 안내문에는 넣지 않는다) */}
                      {result.riskChecks && result.riskChecks.length > 0 ? (
                        <div className="rounded-2xl border border-[#fcd34d] bg-[#fffbeb] p-4 text-[#0e1e3a]" data-testid="claim-risk-checks">
                          <h3 className="mb-1 flex items-center gap-1.5 text-[13.5px] font-extrabold text-[#92400e]">
                            <AlertTriangle className="h-4 w-4" /> 면책·감액·고지의무 점검 {result.riskChecks.length}건
                          </h3>
                          <p className="mb-2 text-[11.5px] text-[#64748b]">설계사 참고용입니다. 고객 안내문에는 들어가지 않습니다. 계약일과 진단일을 비교한 결과입니다.</p>
                          <ul className="space-y-1.5">
                            {result.riskChecks.map((rc, i) => (
                              <li key={i} className="flex items-start gap-2 text-[12.5px] leading-5">
                                <span className="mt-0.5 shrink-0 rounded bg-[#fef3c7] px-1.5 py-0.5 text-[11px] font-extrabold text-[#92400e]">{rc.kind}</span>
                                <span className="text-[#334155]">
                                  {rc.company || rc.coverage ? <b className="text-[#0e1e3a]">{[rc.company, rc.coverage].filter(Boolean).join(' · ')} </b> : null}
                                  {rc.detail}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

                      {/* 부지급·삭감 주의 포인트 */}
                        {result.cautions.length > 0 ? (
                          <div className="rounded-2xl border border-rose-200 bg-rose-50/60 p-4">
                            <h3 className="mb-2 flex items-center gap-1.5 text-[13px] font-extrabold text-rose-700">
                              <AlertTriangle className="h-4 w-4" /> 부지급·삭감 주의 포인트
                            </h3>
                            <ul className="space-y-1 text-[12px] leading-6 text-rose-800/90">
                              {result.cautions.map((c, i) => (
                                <li key={i}>· {c}</li>
                              ))}
                            </ul>
                          </div>
                        ) : null}


            {/* 이번 계산에 참고한 판례·분쟁조정 (대표 승인 자료) */}
                      {result.precedentsUsed && result.precedentsUsed.length > 0 ? (
                        <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
                          <h3 className="mb-1 flex items-center gap-1.5 text-[13px] font-extrabold text-[#0e1e3a]">
                            <Scale className="h-4 w-4 text-[#1b64da]" /> 참고한 판례·분쟁조정 {result.precedentsUsed.length}건
                          </h3>
                          <ul className="space-y-1">
                            {result.precedentsUsed.map((p, i) => (
                              <li key={i} className="text-[12.5px] leading-5 text-[#334155]">
                                <span className="mr-1 rounded bg-[#e8f3ff] px-1.5 py-0.5 text-[11px] font-bold text-[#1b64da]">{p.issue || '쟁점'}</span>
                                {p.sourceUrl ? (
                                  <a href={p.sourceUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-[#1957c2] underline underline-offset-2">{p.title}</a>
                                ) : (
                                  <b>{p.title}</b>
                                )}
                                {p.caseNo ? <span className="ml-1 text-[#64748b]">({p.caseNo})</span> : null}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
            {!canDeepReview && riskCheckCount === 0 && result.cautions.length === 0 && !(result.precedentsUsed && result.precedentsUsed.length > 0) ? (
              <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[12.5px] text-[#64748b]">
                이 결과에는 표시할 주의 사항이나 판례 근거가 없습니다.
              </div>
            ) : null}
          </div>

          {/* ③ 보내기·팩스 — 카톡 안내문 · 청구서 양식 이동 · 추천 보험사·팩스 */}
          <div
            role="tabpanel"
            id="claim-panel-send"
            aria-labelledby="claim-tab-send"
            data-testid="claim-panel-send"
            className={['space-y-4', resultTab === 'send' ? '' : 'hidden'].join(' ')}
          >
            {/* 고객 발송 안내문 */}
                      <div className="rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a] p-4 sm:p-5">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-[#0e1e3a]">
                            <Send className="h-4 w-4 text-[#1b64da]" /> 고객 발송용 안내문 (카톡 그대로 전송)
                          </h3>
                          {result.companies.length > 0 ? (
                            <div className="inline-flex shrink-0 rounded-xl bg-[#f1f5f9] p-1 text-[12px] font-bold sm:ml-auto" role="tablist" aria-label="안내문 종류">
                              {(
                                [
                                  ['benefit', '보장별 정리'],
                                  ['ai', 'AI 문장']
                                ] as const
                              ).map(([k, label]) => (
                                <button
                                  key={k}
                                  type="button"
                                  role="tab"
                                  aria-selected={msgMode === k}
                                  onClick={() => {
                                    setMsgMode(k)
                                    setMessage(messageFor(result, viewJob?.customerName ?? faxCustomer?.name ?? manualName, k))
                                  }}
                                  className={['whitespace-nowrap rounded-lg px-2.5 py-1 transition', msgMode === k ? 'bg-white text-[#2272eb] shadow-sm' : 'text-[#475569] hover:text-[#0e1e3a]'].join(' ')}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => writeClipboard(message, setCopiedMsg)}
                            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-[#2272eb] px-3 py-1.5 text-xs font-bold text-white hover:brightness-125"
                          >
                            {copiedMsg ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                            {copiedMsg ? '복사됨' : '안내문 복사'}
                          </button>
                        </div>
                        <textarea
                          value={message}
                          onChange={(e) => setMessage(e.target.value)}
                          rows={msgMode === 'benefit' && result.companies.length > 0 ? 16 : 7}
                          className="w-full rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3 text-[13px] leading-6 text-[#0e1e3a] outline-none focus:border-[#2272eb]"
                        />
                        <p className="mt-1 text-[11px] text-[#64748b]">보내기 전에 자유롭게 수정하세요.</p>
                      </div>

            {/* 청구서 양식(동의·서명)까지 만들려면 ③ 보험금 청구 Step 4 로 넘긴다 */}
                      {result.companies.length > 0 ? (
                        <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a]">
                          <h3 className="text-[14px] font-extrabold text-[#0e1e3a]">보험사 청구서 양식까지 채우려면</h3>
                          <p className="mt-1 text-[12.5px] leading-5 text-[#475569]">
                            고객·보험사 {result.companies.length}곳·진료일·진단명과 서류 {faxFiles.length}개를 그대로 넘겨, 청구서 작성·동의·서명까지 이어서 합니다.
                          </p>
                          <button
                            type="button"
                            onClick={() => makeClaimFromResult()}
                            className="mt-3 inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-[#2272eb] bg-white px-4 py-2.5 text-[14px] font-extrabold text-[#1b64da] hover:bg-[#f0f6ff]"
                          >
                            이 결과로 청구서 만들기 <ArrowRight className="h-4 w-4" />
                          </button>
                        </div>
                      ) : null}

            {/* ③ 보험금 청구 Step 4 로 넘기기 — 담보별 추천 카드 + [③ 보험금 청구에서 PDF 만들기 →] */}
                      <ClaimFaxPanel
                        result={result}
                        onOpenClaimForm={(selectedInsurers) => makeClaimFromResult(selectedInsurers)}
                      />
            <details className="group rounded-2xl border border-[#e2e8f0] bg-white" data-testid="assistant-fax-usage-result-details">
              <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-[12.5px] font-bold text-[#1e293b] [&::-webkit-details-marker]:hidden">
                <span>
                  <Receipt className="mr-1 inline h-3.5 w-3.5 text-[#1b64da]" /> 팩스 사용량
                  <span className="font-semibold text-[#64748b]"> (이번 달 자동청구 팩스 장수·사용료)</span>
                </span>
                <ChevronDown className="h-4 w-4 shrink-0 text-[#64748b] transition group-open:rotate-180" />
              </summary>
              <div className="border-t border-[#e2e8f0] bg-white p-3">
                <FaxUsageCard />
              </div>
            </details>
          </div>

          {/* ④ 서류·이의 — 읽은 서류 · 필요 서류 · 제외 담보 · 재검토 요청서 */}
          <div
            role="tabpanel"
            id="claim-panel-docs"
            aria-labelledby="claim-tab-docs"
            data-testid="claim-assistant-more"
            className={['space-y-4', resultTab === 'docs' ? '' : 'hidden'].join(' ')}
          >
            {/* 판독된 서류 */}
                      {result.docs.length > 0 ? (
                        <div className="rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a] p-4">
                          <div className="mb-2 text-[12px] font-bold text-[#334155]">판독된 서류 {result.docs.length}건</div>
                          <div className="flex flex-wrap gap-1.5">
                            {result.docs.map((d) => (
                              <span
                                key={d.index}
                                title={d.fileName ?? ''}
                                className={[
                                  'inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold',
                                  DOC_TYPE_STYLE[d.docType] ?? DOC_TYPE_STYLE['기타']
                                ].join(' ')}
                              >
                                <FileText className="h-3 w-3 shrink-0" />
                                <span className="truncate">
                                  {d.docType}
                                  {d.insurer ? ` · ${d.insurer}` : ''}
                                </span>
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      {/* 청구 시 필요 서류 */}
                        {result.neededDocs.length > 0 ? (
                          <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4">
                            <h3 className="mb-2 flex items-center gap-1.5 text-[13px] font-extrabold text-[#0e1e3a]">
                              <FileText className="h-4 w-4 text-[#1b64da]" /> 청구 시 필요 서류
                            </h3>
                            <div className="flex flex-wrap gap-1.5">
                              {result.neededDocs.map((d, i) => (
                                <span key={i} className="rounded-full border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-1 text-[11px] font-medium text-[#334155]">
                                  {d}
                                </span>
                              ))}
                            </div>
                          </div>
                        ) : null}

            {/* 지급 제외 담보 (전수 검토 결과) */}
                      {result.excluded && result.excluded.length > 0 ? (
                        <div className="rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a] p-4">
                          <h3 className="mb-1 flex items-center gap-1.5 text-[13px] font-extrabold text-[#0e1e3a]">
                            <Scale className="h-4 w-4 text-[#64748b]" /> 받기 어려운 담보 {result.excluded.length}건
                          </h3>
                          <p className="mb-2 text-[11px] text-[#64748b]">증권의 전 담보를 빠짐없이 검토한 결과입니다 — 사유가 부당해 보이면 아래 재검토 요청서를 활용하세요.</p>
                          <ul className="space-y-1.5">
                            {result.excluded.map((e, i) => (
                              <li key={i} className="flex items-start gap-2 text-[12px] leading-5">
                                <span className="mt-0.5 shrink-0 rounded bg-[#f1f5f9] px-1.5 py-0.5 text-[11px] font-bold text-[#475569]">어려움</span>
                                <span className="text-[#1e293b]">
                                  <b>{e.coverage}</b> — <span className="text-[#475569]">{e.reason}</span>
                                  {e.hint ? <span className="mt-0.5 block text-[#1957c2]">이런 경우 받을 수 있음: {e.hint}</span> : null}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

            {/* 재검토 요청서 */}
                      <div className="rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a] p-4 sm:p-5">
                        <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-[#0e1e3a]">
                          <ShieldCheck className="h-4 w-4 text-[#1b64da]" /> 보상팀이 지급을 거절했나요? — 재검토 요청서
                        </h3>
                        <p className="mt-1 text-[12px] leading-5 text-[#64748b]">
                          보상팀의 부지급/삭감 통보 내용을 붙여넣으면, 약관 조항을 근거로 한 <b className="text-[#334155]">이의(재검토) 요청서</b>를
                          만들어 드립니다.
                        </p>
                        <textarea
                          value={rejection}
                          onChange={(e) => setRejection(e.target.value)}
                          rows={3}
                          placeholder='예: "상해수술비는 약관상 수술 정의에 해당하지 않아 부지급 처리되었습니다" (문자/통화 내용 그대로)'
                          className="mt-3 w-full rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3 text-[13px] leading-6 text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#2272eb]"
                        />
                        {/* 원본 서류 재첨부 (선택) — 거절 사유가 서류 내용을 다툴 때 원본을 재판독해 반박 강화 */}
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-[12px] font-bold text-[#334155] transition hover:border-[#2272eb]">
                            📎 관련 원본 서류 재첨부 (선택, 최대 4개)
                            <input
                              type="file"
                              multiple
                              accept="application/pdf,image/*"
                              className="hidden"
                              onChange={(e) => {
                                setAppealFiles(Array.from(e.target.files ?? []).slice(0, 4))
                                e.target.value = ''
                              }}
                            />
                          </label>
                          {appealFiles.map((f) => (
                            <span key={f.name} className="inline-flex items-center gap-1 rounded-full border border-[#cfe3ff] bg-[#e8f3ff] px-2 py-0.5 text-[11px] font-medium text-[#2272eb]">
                              {f.name}
                              <button type="button" onClick={() => setAppealFiles((xs) => xs.filter((x) => x !== f))} className="font-bold">×</button>
                            </span>
                          ))}
                        </div>
                        {appealFiles.length > 0 ? (
                          <p className="mt-1 text-[11px] text-[#64748b]">첨부한 원본을 AI가 다시 판독해, 거절 사유가 다투는 내용을 원문 인용으로 반박합니다.</p>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => void runAppeal()}
                          disabled={!rejection.trim() || appealLoading}
                          className={[
                            'mt-2 inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-[13px] font-extrabold transition',
                            rejection.trim() && !appealLoading
                              ? 'bg-[#2272eb] text-white hover:brightness-125'
                              : 'cursor-not-allowed bg-[#e2e8f0] text-[#64748b]'
                          ].join(' ')}
                        >
                          {appealLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scale className="h-4 w-4" />}
                          {appealLoading ? '약관 근거로 반박문 작성 중…' : '재검토 요청서 생성'}
                        </button>
                        {appealError ? <div className="mt-2 text-[12px] font-medium text-rose-600">{appealError}</div> : null}

                        {appeal ? (
                          <div className="mt-4 space-y-3">
                            {appeal.keyPoints.length > 0 ? (
                              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                                <div className="mb-1 text-[12px] font-extrabold text-emerald-700">핵심 반박 포인트</div>
                                <ul className="space-y-0.5 text-[12px] leading-6 text-emerald-800">
                                  {appeal.keyPoints.map((k, i) => (
                                    <li key={i}>· {k}</li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}
                            <div className="relative">
                              <div className="whitespace-pre-wrap rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-4 pr-12 text-[13px] leading-7 text-[#0e1e3a]">
                                {appeal.appealLetter}
                              </div>
                              <button
                                type="button"
                                onClick={() => writeClipboard(appeal.appealLetter, setCopiedAppeal)}
                                aria-label="요청서 복사"
                                className="absolute right-3 top-3 rounded-lg border border-[#e2e8f0] bg-white p-1.5 text-[#475569] hover:text-[#1b64da]"
                              >
                                {copiedAppeal ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
            {result.docs.length === 0 && result.neededDocs.length === 0 && !(result.excluded && result.excluded.length > 0) ? (
              <div className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[12.5px] text-[#64748b]">
                읽은 서류 정보가 없습니다.
              </div>
            ) : null}
          </div>

          <p className="pb-2 text-center text-[11px] text-[#64748b]">
                      본 분석은 AI 손해사정 추정으로, 실제 지급액·지급 여부는 보험사 심사 결과에 따라 달라질 수 있습니다.
                    </p>
                  </>
                ) : null}

    </div>
  )
}

/**
 * 파일 목록 — 한 줄에 하나. 오른쪽 두 버튼으로 병원 서류인지 보장분석·증권(가입 내역)인지 고른다.
 * 병원 서류는 보험사에 내는 것, 보장분석·증권은 어느 회사에 청구할지 알아내는 데만 쓰고 보험사에는 보내지 않는다.
 */
/** 업로드 화면 오른쪽 '무엇을 올리나요' 체크 칸 — 올린 파일 수에 따라 체크가 켜진다. */
function UploadChecklist({ hospitalCount, coverageCount }: { hospitalCount: number; coverageCount: number }): JSX.Element {
  const rows = [
    { done: hospitalCount > 0, title: '병원 서류', desc: '진단서 · 입퇴원/수술확인서 · 진료비영수증', count: hospitalCount, must: true },
    { done: coverageCount > 0, title: '보장분석표 · 증권', desc: '있어야 어느 회사에 청구할지 알 수 있어요', count: coverageCount, must: false }
  ]
  return (
    <div className="hidden rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] lg:block" data-testid="claim-assistant-checklist">
      <h2 className="text-[15px] font-extrabold text-[#0e1e3a]">무엇을 올리나요</h2>
      <ul className="mt-2.5 space-y-2">
        {rows.map((r) => (
          <li key={r.title} className="flex items-start gap-2.5 rounded-xl bg-[#f8fafc] px-3 py-2.5">
            <span
              className={[
                'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full',
                r.done ? 'bg-[#059669] text-white' : 'border-2 border-[#cbd5e1] bg-white'
              ].join(' ')}
              aria-hidden="true"
            >
              {r.done ? <Check className="h-3 w-3" strokeWidth={3} /> : null}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-extrabold text-[#0e1e3a]">
                {r.title}
                {r.done ? (
                  <span className="rounded-full bg-[#d1fae5] px-1.5 py-0.5 text-[11px] font-bold text-[#065f46]">{r.count}개</span>
                ) : r.must ? (
                  <span className="rounded-full bg-[#e8f3ff] px-1.5 py-0.5 text-[11px] font-bold text-[#1b64da]">필수</span>
                ) : (
                  <span className="rounded-full bg-[#fef3c7] px-1.5 py-0.5 text-[11px] font-bold text-[#92400e]">추천</span>
                )}
              </span>
              <span className="mt-0.5 block text-[12px] leading-4 text-[#64748b]">{r.desc}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2.5 text-[11.5px] leading-4 text-[#64748b]">서류는 분석 후 바로 폐기되고 서버에 저장되지 않습니다.</p>
    </div>
  )
}

function FileKindList({
  files,
  kindOf,
  onSetKind,
  onRemove
}: {
  files: File[]
  kindOf: (f: File) => ClaimFileKind
  onSetKind: (f: File, kind: ClaimFileKind) => void
  onRemove?: (index: number) => void
}): JSX.Element {
  return (
    <ul className="space-y-1.5">
      {files.map((f, i) => {
        const isPdf = f.type === 'application/pdf'
        const over = fileSizeIssue(f) !== null
        const kind = kindOf(f)
        return (
          <li
            key={`${f.name}:${f.size}:${i}`}
            className={['flex items-center gap-2 rounded-xl border px-2.5 py-2', over ? 'border-[#fda4af] bg-[#fff1f2]' : 'border-[#e2e8f0] bg-white'].join(' ')}
          >
            <span className={['flex h-8 w-8 shrink-0 items-center justify-center rounded-md', isPdf ? 'bg-[#fff1f2] text-[#be123c]' : 'bg-[#e0f2fe] text-[#0369a1]'].join(' ')}>
              {isPdf ? <FileText className="h-4 w-4" /> : <ImageIcon className="h-4 w-4" />}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[12.5px] font-semibold text-[#0e1e3a]">{f.name || '이름 없는 파일'}</div>
              <div className={['text-[10.5px]', over ? 'font-bold text-[#be123c]' : 'text-[#64748b]'].join(' ')}>
                {(f.size / 1024 / 1024).toFixed(1)}MB{over ? ' · 용량 초과' : ''}
              </div>
            </div>
            <div className="flex shrink-0 overflow-hidden rounded-lg border border-[#cbd5e1]" role="group" aria-label={`${f.name} 서류 구분`}>
              {(
                [
                  ['medical', '병원 서류'],
                  ['coverage', '보장분석·증권']
                ] as [ClaimFileKind, string][]
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kind === k}
                  onClick={() => onSetKind(f, k)}
                  className={[
                    'min-h-[34px] px-2.5 text-[11.5px] font-extrabold transition',
                    kind === k ? (k === 'coverage' ? 'bg-[#0e1e3a] text-white' : 'bg-[#2272eb] text-white') : 'bg-white text-[#64748b] hover:bg-[#f1f5f9]'
                  ].join(' ')}
                >
                  {label}
                </button>
              ))}
            </div>
            {onRemove ? (
              <button type="button" onClick={() => onRemove(i)} aria-label="삭제" className="shrink-0 rounded p-1 text-[#475569] hover:bg-[#f1f5f9] hover:text-[#be123c]">
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

/** 분석 진행 패널 — 준비(압축) → 배치 판독 → 종합 계산 3단계 진행률. */
function AnalyzingPanel({
  progress,
  fileCount,
  onBackground
}: {
  progress: ClaimProgress | null
  fileCount: number
  onBackground: () => void
}): JSX.Element {
  const stage = progress?.stage ?? 'prepare'
  const pct = claimProgressPct(progress)
  // 한 단계가 몇 분씩 걸릴 때(약관 웹 확인 등) 화면이 멈춘 것처럼 보이지 않게 — 이 단계 경과 시간을 1초마다 보여 준다
  const stepKey = `${stage}:${progress?.batch ?? 0}`
  const [stepStart, setStepStart] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setStepStart(Date.now())
  }, [stepKey])
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [])
  const sec = Math.max(0, Math.floor((now - stepStart) / 1000))
  const elapsed = sec >= 60 ? `${Math.floor(sec / 60)}분 ${sec % 60}초` : `${sec}초`
  const title =
    stage === 'prepare'
      ? '서류 압축·준비 중…'
      : stage === 'extract'
        ? '서류 정밀 판독 중…'
        : stage === 'coverage'
          ? '보장분석표·증권에서 회사별 가입 담보 읽는 중…'
        : stage === 'research'
          ? '공식 약관 웹 검색·대조 중…'
          : stage === 'audit'
            ? '2차 감사 — 빠진 보험금 재검사 중…'
            : '회사별 보험금 계산 · 약관 대조 중…'
  const detail =
    stage === 'prepare' && progress
      ? `파일 ${progress.batch}/${progress.totalBatches} — ${(progress.fileNames ?? []).join(', ')}`
      : stage === 'extract' && progress
        ? `배치 ${progress.batch}/${progress.totalBatches} — ${(progress.fileNames ?? []).join(', ')}`
        : stage === 'coverage' && progress
          ? `${(progress.fileNames ?? []).join(', ')}${progress.totalBatches > 1 ? ` — ${progress.batch}/${progress.totalBatches} 묶음` : ''} (1~2분 걸립니다)`
        : stage === 'research' && progress
          ? `${(progress.fileNames ?? []).join(', ')} 공식 약관 동시 확인 — ${progress.batch}/${progress.totalBatches}곳 끝남`
          : stage === 'audit'
            ? '담보 전수 대조 · 계산 재검산 · 놓친 청구 탐색'
            : stage === 'synthesize'
              ? '담보별 금액 · 근거 조항 · 숨은 청구 · 고객 안내문 작성'
              : `서류 ${fileCount}개 준비 중`
  return (
    <div className="rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a] p-6">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#2272eb]">
          <Loader2 className="h-5 w-5 animate-spin text-white" />
        </span>
        <div className="min-w-0">
          <div className="text-sm font-extrabold text-[#0e1e3a]">{title}</div>
          <div className="mt-0.5 truncate text-[12px] text-[#64748b]">{detail}</div>
          <div className="mt-0.5 text-[12px] font-semibold tabular-nums text-[#2272eb]">
            진행 중 · 이 단계 {elapsed}
            {stage === 'research' ? ' (회사마다 최대 3분)' : ''}
          </div>
        </div>
      </div>
      <div className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-[#f1f5f9]">
        <div
          className="h-full rounded-full bg-[#2272eb] transition-all duration-700"
          style={{ width: `${pct}%` }}
        />
      </div>
      <p className="mt-3 text-[11px] leading-5 text-[#64748b]">
        서류가 많을수록 시간이 걸립니다(한 번에 3장씩, 장당 30초~1분). <b className="text-[#475569]">다른 화면으로 이동해도 분석은 계속되고</b>,
        완료되면 우하단 알림으로 알려드립니다.
      </p>
      <button
        type="button"
        onClick={onBackground}
        className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2 text-[12px] font-semibold text-[#334155] hover:bg-white"
      >
        <UploadCloud className="h-3.5 w-3.5" /> 백그라운드로 두고 다른 서류 올리기
      </button>
    </div>
  )
}

/** Copy text to the clipboard and flash a "copied" flag for 2s. */
/**
 * 복사 — 인앱 브라우저(카톡 등)에서 표준 API가 막히면 execCommand 폴백까지 시도.
 * ⚠ 이전 버전은 실패해도 '복사됨'을 표시해 사용자를 속였다(붙여넣으면 빈 값).
 * 이제 **실제 성공했을 때만** 체크 표시를 켠다.
 */
function writeClipboard(text: string, setFlag: (v: boolean) => void): void {
  void copyText(text).then((ok) => {
    if (!ok) return
    setFlag(true)
    window.setTimeout(() => setFlag(false), 2000)
  })
}

import { buildCoverageOverview } from '@renderer/services/commercial/coverageOverview'
import { buildSurgeryRows, buildSplitRows, type SplitRow } from '@renderer/services/commercial/surgeryBenefit'
import { classifyFracture } from '@renderer/services/commercial/fractureBenefit'
import { buildDiagnosisRows, DIAGNOSIS_CATEGORIES, DIAGNOSIS_GROUP_LABEL, type DiagnosisCategory } from '@renderer/services/commercial/diagnosisBenefit'
import DraftNotice from '@renderer/components/system/DraftNotice'
import { useDraft } from '@renderer/services/draft/draftStore'
import CoverageGridTable from '@renderer/components/coverage/CoverageGridTable'
import { SilsonTermsModal, type SilsonEntry } from '@renderer/components/coverage/SilsonTermsModal'
import { canonComparison, silsonDetail } from '@renderer/services/commercial/coverageGrid'
import { isSilsonGen } from '@renderer/services/commercial/silsonTerms'
import { useSession } from '@renderer/navigation/SessionContext'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRightLeft, UploadCloud, Loader2, FileText, X, Download, Sparkles, CheckCircle2, AlertTriangle, TrendingDown, TrendingUp, PlusCircle, MinusCircle, ChevronDown, ChevronUp, Save, UserRound, FolderOpen, Trash2, RotateCcw, FileSignature, FileSpreadsheet } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import CoverageNextSteps, { HubCustomerChip, ProposalWorkspaceLoader } from '@renderer/components/coverage/CoverageNextSteps'
import KbCoverageFetch from '@renderer/components/coverage/KbCoverageFetch'
import { useNavigation } from '@renderer/navigation/NavigationContext'
import { addProposalFiles } from '@renderer/services/commercial/proposalWorkspaceStore'
import { setPlanRequestPrefill } from '@renderer/services/commercial/planRequestPrefill'
import { COVERAGE_GROUPS, amountPresetsFor, type CoverageItem as PlanCoverageItem } from '@renderer/services/commercial/planRequestService'
import { getHubCustomer, setHubCustomer, subscribeHubCustomer } from '@renderer/services/insurance-hub/insuranceHubStore'
import FileDropZone from '@renderer/components/ui/FileDropZone'
import { listCustomers } from '@renderer/services/commercial/customerService'
import type { CustomerRecord } from '@shared/commercial/models'
import { useIsMobile } from '@renderer/navigation/appTarget'
import { buildDailyTable, hasDailyData, sumDailyTables, unparsedDailyItems, HOSPITAL_TYPES, type DailyCause, type DailyCell, buildCareRows } from '@renderer/services/commercial/hospitalDailyBenefit'
import {
  extractCoverage,
  buildBeforeAfter,
  exportBeforeAfterXlsx,
  buildComparison,
  comparePlans,
  exportComparisonXlsx,
  saveBAAnalysis,
  listBAAnalyses,
  deleteBAAnalysis,
  fmtWon,
  payingPremium,
  fmtManwon,
  cellAmountLabel,
  rowSums,
  type AnalysisDoc,
  type SavedBAAnalysis,
  type CompareVerdict,
  type CellItem,
  type ExtractedDoc
} from '@renderer/services/commercial/beforeAfterCoverageService'

/**
 * 보장분석 이전이후 — 기존/신규 가입제안서·증권 PDF를 올리면 AI가 담보·가입금액을 뽑아
 * 이전(기존) → 이후(신규)를 카테고리별로 한눈에 비교해 준다. 엑셀로도 내려받는다.
 * 이후(신규) 파일이 2개 이상이면 합치지 않고 회사별로 나란히 비교 + AI 총평.
 * 고객에 저장·다시 열기 지원. 흰 카드 + 진한 글자(대비 규칙) 준수.
 */

type Kind = 'before' | 'after'
interface Item {
  id: string
  file: File
  kind: Kind
  status: 'pending' | 'running' | 'done' | 'error'
  /** 긴 문서를 나눠 읽을 때 진행 상황(예: '3/7') */
  progress?: string
  doc?: ExtractedDoc
  error?: string
  /** 보장분석표 한 파일을 증권별로 나눈 줄이면 원래 파일 이름 */
  fromFile?: string
}

/** 이 기기에 임시 저장하는 내용(분석이 끝난 문서만 — 파일 자체는 저장하지 않는다). */
interface BADraft {
  docs: { id: string; kind: Kind; name: string; doc: ExtractedDoc }[]
  customerName: string
  customerId?: string
  currentId?: string
  verdict?: CompareVerdict
  excluded: string[]
}

/** 폰처럼 좁은 화면용 짧은 회사명 — 'DB손해보험'→'DB', '메리츠화재'→'메리츠', '흥국생명'→'흥국생명'. */
function shortInsurer(label: string): string {
  const [ins, prod] = label.split(' · ')
  const base = ins.replace(/손해보험|화재해상보험|화재해상|화재보험|화재|해상보험|해상/g, '').replace(/생명보험/g, '생명').trim() || ins
  return prod ? `${base} ${prod.slice(0, 4)}` : base
}

/** 종류별 탭으로 따로 보여주는 카테고리 — 합계를 내지 않고 해당 탭을 안내한다. */
const SPLIT_TAB_NOTE: Record<string, string> = {
  입원비: '‘입원비’ 탭에서 병원별 금액 확인 (합산 안 함)',
  수술비: '‘수술비’ 탭에서 종류별 금액 확인 (합산 안 함)',
  상해골절: '‘골절·화상’ 탭에서 종류별 금액 확인 (합산 안 함)',
  암진단: '‘진단비’ 탭에서 종류별 금액 확인 (합산 안 함)',
  유사암: '‘진단비’ 탭에서 종류별 금액 확인 (합산 안 함)',
  뇌혈관진단: '‘진단비’ 탭에서 종류별 금액 확인 (합산 안 함)',
  심장진단: '‘진단비’ 탭에서 종류별 금액 확인 (합산 안 함)',
  항암치료: '‘진단비’ 탭에서 종류별 금액 확인 (합산 안 함)'
}

/** 회사별 안 색(이전은 회색 고정). */
const PLAN_COLORS = ['#4f46e5', '#0891b2', '#d97706', '#be185d', '#059669', '#7c3aed', '#b45309', '#0f766e']

/** 보장분석표 카테고리 → 설계 요청서 특약 그룹(COVERAGE_GROUPS.category) */
const BA_TO_PLAN_CATEGORY: Record<string, string> = {
  사망: '사망',
  후유장해: '사망',
  암진단: '암 진단비',
  유사암: '암 진단비',
  항암치료: '암 진단비',
  뇌혈관진단: '뇌 진단비',
  심장진단: '심장',
  입원비: '입원비',
  수술비: '수술비',
  암수술입원: '암 수술비',
  상해골절: '골절',
  실손의료비: '실손의료비',
  배상책임: '일배책',
  운전자: '운전자',
  치아: '치아'
}

const rid = (): string => `d-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
export default function BeforeAfterCoveragePage(): JSX.Element {
  const { navigate } = useNavigation()
  const [items, setItems] = useState<Item[]>([])
  // 실비 칸을 누르면 뜨는 약관 상세 창
  const [silsonModal, setSilsonModal] = useState<{ entries: SilsonEntry[]; initial: number } | null>(null)
  const [customerName, setCustomerName] = useState('')
  const [analyzing, setAnalyzing] = useState(false)
  const [note, setNote] = useState<string | undefined>()
  // 종류별 보기에서 펼친 칸 (null = 아직 손대지 않음 → 첫 칸만 열림)
  const [openKinds, setOpenKinds] = useState<Set<string> | null>(null)
  // 고객 연결 · 저장 · 이력
  const [customers, setCustomers] = useState<CustomerRecord[]>([])
  const [custQuery, setCustQuery] = useState('')
  const [custOpen, setCustOpen] = useState(false)
  const [customerId, setCustomerId] = useState<string | undefined>()
  const [saved, setSaved] = useState<SavedBAAnalysis[]>([])
  const [currentId, setCurrentId] = useState<string | undefined>()
  const [saveBusy, setSaveBusy] = useState(false)
  const [saveMsg, setSaveMsg] = useState<string | undefined>()
  // AI 총평 (고객 저장 시 함께 저장·복원)
  const [verdict, setVerdict] = useState<CompareVerdict | undefined>()
  const [verdictBusy, setVerdictBusy] = useState(false)
  const [verdictMsg, setVerdictMsg] = useState<string | undefined>()
  const isMobile = useIsMobile()
  const [dailyCause, setDailyCause] = useState<DailyCause>('질병')
  const [dailyCare, setDailyCare] = useState<'none' | 'caregiver' | 'integrated'>('none')
  const [resultTab, setResultTab] = useState<'grid' | 'summary' | 'kinds' | 'detail'>('grid')
  // 결과가 나온 뒤에는 누른 메뉴 하나만 보인다 — 증권 올리기·고르기 화면은 [증권 올리기]를 눌렀을 때만.
  const [filesOpen, setFilesOpen] = useState(false)
  // 비교에서 뺀 회사안(체크 해제) — 저장에는 영향 없음
  const [excluded, setExcluded] = useState<string[]>([])
  const restoredVerdict = useRef<{ key: string; verdict?: CompareVerdict } | undefined>()

  useEffect(() => {
    void (async () => {
      // 내 담당 고객만 — 대표·총무처럼 전체를 볼 수 있는 계정에서도 다른 직원의 고객이 검색칸에 섞이지 않게 한다.
      const r = await listCustomers({ mineOnly: true })
      if (r.ok) setCustomers(r.customers)
      const s = await listBAAnalyses()
      if (s.ok) setSaved(s.items)
    })()
  }, [])

  const custMatches = useMemo(() => {
    const q = custQuery.trim().toLowerCase()
    if (!q) return customers.slice(0, 8)
    return customers.filter((c) => c.name.toLowerCase().includes(q) || (c.phone ?? '').includes(q)).slice(0, 8)
  }, [customers, custQuery])

  const pickCustomer = (c: CustomerRecord): void => {
    setCustomerId(c.id)
    setCustomerName(c.name)
    setCustQuery(c.name)
    setCustOpen(false)
    setHubCustomer(c)
  }

  // 보험 허브 "작업 고객" 과 양방향 동기화 — 다른 도구에서 고른 고객이 이어지고, 여기서 고른 고객도 허브에 남는다.
  useEffect(() => {
    const apply = (c: CustomerRecord): void => {
      setCustomerId(c.id)
      setCustomerName(c.name)
      setCustQuery(c.name)
    }
    const hub = getHubCustomer()
    if (hub) apply(hub)
    return subscribeHubCustomer((c) => {
      if (c) apply(c)
      else setCustomerId(undefined)
    })
  }, [])

  // 저장된 분석 다시 열기 — AnalysisDoc[] → Item[](status:'done')로 복원
  const loadSaved = (s: SavedBAAnalysis): void => {
    setFilesOpen(false)
    const restored = s.docs.map((d) => ({
      id: d.id || rid(),
      file: new File([], `${d.insurer || '저장'}.pdf`, { type: 'application/pdf' }),
      kind: d.kind,
      status: 'done' as const,
      doc: { insurer: d.insurer, product: d.product, monthlyPremium: d.monthlyPremium, ...(d.paidUp ? { paidUp: true } : {}), contractDate: d.contractDate ?? null, items: d.items }
    }))
    // 저장된 AI 총평도 함께 복원 (문서 구성이 바뀌면 아래 effect 가 지운다)
    restoredVerdict.current = { key: restored.map((it) => `${it.id}:${it.kind}`).join('|'), verdict: s.verdict }
    setVerdict(s.verdict)
    setVerdictMsg(undefined)
    setExcluded([])
    setItems(restored)
    setCustomerId(s.customerId)
    setCustomerName(s.customerName)
    setCustQuery(s.customerName)
    setCurrentId(s.id)
    setSaveMsg(undefined)
    setNote(undefined)
  }

  /** PC 워커가 KB 에서 받아 넣은 분석 열기 */
  const openFetched = async (analysisId: string): Promise<boolean> => {
    const l = await listBAAnalyses(customerId)
    const found = l.ok ? l.items.find((s) => s.id === analysisId) : undefined
    if (!found) return false
    setSaved((prev) => [found, ...prev.filter((s) => s.id !== found.id)])
    loadSaved(found)
    return true
  }

  const removeSaved = async (id: string): Promise<void> => {
    const r = await deleteBAAnalysis(id)
    if (r.ok) {
      setSaved((prev) => prev.filter((s) => s.id !== id))
      if (currentId === id) setCurrentId(undefined)
    } else {
      setSaveMsg(r.error || '삭제에 실패했습니다.')
    }
  }

  const addFiles = (files: File[]): void => {
    const ok = files.filter((f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf') || /^image\//.test(f.type))
    if (ok.length === 0) {
      setNote('PDF 또는 사진(JPG·PNG) 파일만 올릴 수 있습니다.')
      return
    }
    setNote(undefined)
    // 보장분석표(KB 등)는 보통 '기존 보험' 자료라 이전(기존)으로 먼저 골라 둔다
    const guessKind = (f: File): Kind => (/보장\s*분석|kb/i.test(f.name) ? 'before' : 'after')
    setItems((prev) => [...prev, ...ok.map((file) => ({ id: rid(), file, kind: guessKind(file), status: 'pending' as const }))])
    // 제안서 PDF 는 허브 공용 저장소에도 남긴다 — 제안서 담보 합산·최저가 복합설계에서 다시 올리지 않고 쓴다.
    addProposalFiles(ok, '보장분석표')
  }
  /** 다른 화면에서 이미 올린 제안서를 공용 저장소에서 불러온다(이미 올린 파일은 건너뛴다). */
  const loadWorkspaceFiles = (files: File[]): void => {
    const have = new Set(items.map((it) => `${it.file.name}::${it.file.size}::${it.file.lastModified}`))
    const fresh = files.filter((f) => !have.has(`${f.name}::${f.size}::${f.lastModified}`))
    if (fresh.length === 0) {
      setNote('이미 올려 둔 제안서입니다.')
      return
    }
    addFiles(fresh)
    setFilesOpen(true)
  }
  const setKind = (id: string, kind: Kind): void => setItems((prev) => prev.map((it) => (it.id === id ? { ...it, kind } : it)))
  // 판독 도중 취소 — 지금 읽는 파일의 요청을 끊는다(잘못 올린 파일). 지운 파일은 순서에서 건너뛴다.
  const runAbort = useRef<{ id: string; ctrl: AbortController } | null>(null)
  const stopAll = useRef(false)
  const removedIds = useRef(new Set<string>())
  const removeItem = (id: string): void => {
    removedIds.current.add(id)
    if (runAbort.current?.id === id) runAbort.current.ctrl.abort()
    setItems((prev) => prev.filter((it) => it.id !== id))
  }
  const cancelAnalyze = (): void => {
    stopAll.current = true
    runAbort.current?.ctrl.abort()
  }
  const patch = (id: string, p: Partial<Item>): void => setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...p } : it)))

  /** AI 추출 — 동시 호출 시 과부하로 실패하므로 한 건씩 순서대로 처리. */
  const analyze = async (): Promise<void> => {
    const todo = items.filter((it) => it.status === 'pending' || it.status === 'error')
    if (todo.length === 0 || analyzing) return
    setAnalyzing(true)
    setNote(undefined)
    stopAll.current = false
    removedIds.current.clear()
    for (const it of todo) {
      if (stopAll.current) break
      if (removedIds.current.has(it.id)) continue
      patch(it.id, { status: 'running', error: undefined, progress: undefined })
      const ctrl = new AbortController()
      runAbort.current = { id: it.id, ctrl }
      // 기존 보험(이전)은 KB 보장분석표처럼 여러 증권이 한 파일에 있을 수 있어 증권별로 나눠 읽는다
      const res = await extractCoverage(it.file, ctrl.signal, (d, t) => patch(it.id, { progress: `${d}/${t}` }), { split: it.kind === 'before' })
      runAbort.current = null
      if (res.cancelled) {
        // 지운 파일은 이미 목록에서 빠졌고, '분석 취소'면 대기로 되돌린다
        if (!removedIds.current.has(it.id)) patch(it.id, { status: 'pending', error: undefined })
        continue
      }
      if (removedIds.current.has(it.id)) continue
      const policies = (res.docs ?? []).filter((d) => d.items.length > 0)
      if (res.ok && it.kind === 'before' && policies.length > 1) {
        // 한 파일 → 증권 수만큼 줄로 나눈다(이후 비교·회사별 보기·체크 빼기가 증권 단위로 된다)
        const base = it.file.name.replace(/\.[^.]+$/, '')
        const split: Item[] = policies.map((doc, n) => ({
          id: rid(),
          file: new File([], `${base} · ${n + 1}. ${[doc.insurer, doc.product].filter(Boolean).join(' ') || '증권'}`, { type: 'application/pdf' }),
          kind: 'before' as Kind,
          status: 'done' as const,
          doc,
          fromFile: it.file.name
        }))
        setItems((prev) => prev.flatMap((x) => (x.id === it.id ? split : [x])))
        setNote(`${it.file.name} 에서 증권 ${split.length}건을 찾아 나눴습니다. 빠진 증권이나 잘못 나뉜 줄이 없는지 확인해 주세요.`)
      } else if (res.ok && res.doc && res.doc.items.length === 0) patch(it.id, { status: 'error', error: '담보를 읽지 못했습니다 — 가입제안서·증권이 맞는지 확인해 주세요.' })
      else if (res.ok && res.doc) patch(it.id, { status: 'done', doc: res.doc })
      else {
        patch(it.id, { status: 'error', error: res.error })
        if (res.disabled) {
          setNote('AI 판독 기능이 아직 켜지지 않았습니다(서버 키 미설정). 대표님께 문의해 주세요.')
          break
        }
      }
    }
    runAbort.current = null
    if (stopAll.current) setNote('판독을 취소했습니다. 남은 파일은 대기 상태로 두었어요.')
    setAnalyzing(false)
    if (!stopAll.current) setFilesOpen(false)
  }

  const analysisDocs: AnalysisDoc[] = useMemo(
    () => items.filter((it) => it.status === 'done' && it.doc).map((it) => ({ id: it.id, fileName: it.file.name, kind: it.kind, ...(it.doc as ExtractedDoc) })),
    [items]
  )
  // 체크한 것만 비교에 쓴다 — 회사안(이후)도, 기존 보험(이전)도 하나씩 빼고 볼 수 있다
  const activeDocs = useMemo(() => analysisDocs.filter((d) => !excluded.includes(d.id)), [analysisDocs, excluded])
  const beforeDocs = useMemo(() => analysisDocs.filter((d) => d.kind === 'before'), [analysisDocs])
  const allPlans = useMemo(() => buildComparison(analysisDocs).plans, [analysisDocs])
  const togglePlan = (id: string): void => setExcluded((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  const ba = useMemo(() => buildBeforeAfter(activeDocs), [activeDocs])
  const hasResult = activeDocs.length > 0 && ba.rows.length > 0
  const premiumDiff = ba.afterPremium - ba.beforePremium

  // 회사별 비교 — 이후 파일이 2개 이상이면 합치지 않고 각각 별도 안으로 본다.
  const cmp = useMemo(() => buildComparison(activeDocs), [activeDocs])
  const multi = cmp.plans.length >= 2
  const minPremium = useMemo(() => {
    const ps = cmp.plans.map((p) => p.premium).filter((n) => n > 0)
    return ps.length >= 2 ? Math.min(...ps) : 0
  }, [cmp])

  // 새로고침·앱 재실행에도 남도록 분석이 끝난 문서와 선택 상태를 이 기기에 임시 저장한다.
  const { session: draftSession } = useSession()
  const doneItems = items.filter((it) => it.status === 'done' && it.doc)
  useDraft<BADraft>(
    'coverage-before-after',
    draftSession.id,
    doneItems.length > 0
      ? {
          docs: doneItems.map((it) => ({ id: it.id, kind: it.kind, name: it.file.name, doc: it.doc as ExtractedDoc })),
          customerName,
          customerId,
          currentId,
          verdict,
          excluded
        }
      : null,
    (d) => {
      const restored = d.docs.map((x) => ({ id: x.id, file: new File([], x.name || '저장.pdf', { type: 'application/pdf' }), kind: x.kind, status: 'done' as const, doc: x.doc }))
      restoredVerdict.current = { key: restored.filter((it) => !(d.excluded ?? []).includes(it.id)).map((it) => `${it.id}:${it.kind}`).join('|'), verdict: d.verdict }
      setItems(restored)
      setExcluded(d.excluded ?? [])
      setVerdict(d.verdict)
      setCustomerName(d.customerName ?? '')
      setCustQuery(d.customerName ?? '')
      setCustomerId(d.customerId)
      setCurrentId(d.currentId)
      setFromDraft(true)
    }
  )
  const [fromDraft, setFromDraft] = useState(false)
  const resetAll = (): void => {
    restoredVerdict.current = undefined
    setItems([])
    setExcluded([])
    setVerdict(undefined)
    setCustomerName('')
    setCustQuery('')
    setCustomerId(undefined)
    setCurrentId(undefined)
    setFromDraft(false)
    setNote(undefined)
    setSaveMsg(undefined)
    setVerdictMsg(undefined)
    setFilesOpen(false)
    setResultTab('grid')
    setOpenKinds(null)
    setHubCustomer(null)
  }
  /** 전체 초기화 버튼 — 물어본 뒤 올린 파일·결과·고객 선택을 모두 비운다 (고객에 저장해 둔 분석은 지우지 않는다) */
  const confirmResetAll = (): void => {
    if (analyzing) return
    if (!window.confirm('올린 파일과 분석 결과를 모두 지울까요?\n\n고객에 저장해 둔 분석은 그대로 남습니다.')) return
    resetAll()
  }
  const resetButton = (
    <button
      type="button"
      onClick={confirmResetAll}
      disabled={analyzing}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-[12.5px] font-bold text-[#475569] transition hover:bg-[#f8fafc] disabled:opacity-50"
    >
      <RotateCcw className="h-3.5 w-3.5" /> 전체 초기화
    </button>
  )

  // AI 총평
  const docsKey = activeDocs.map((d) => `${d.id}:${d.kind}`).join('|')
  useEffect(() => {
    // 문서 구성이 바뀌면 총평은 무효 — 단, 방금 다시 연 저장본의 총평은 유지한다.
    const keep = restoredVerdict.current && restoredVerdict.current.key === docsKey ? restoredVerdict.current.verdict : undefined
    setVerdict(keep)
    setVerdictMsg(undefined)
  }, [docsKey])
  const runVerdict = async (): Promise<void> => {
    if (verdictBusy) return
    setVerdictBusy(true)
    setVerdictMsg(undefined)
    const r = await comparePlans(activeDocs)
    if (r.ok && r.verdict) {
      setVerdict(r.verdict)
      restoredVerdict.current = { key: docsKey, verdict: r.verdict }
      // 이미 저장된 분석이면 총평도 바로 저장본에 반영
      if (currentId && customerName.trim()) {
        const sv = await saveBAAnalysis({ id: currentId, customerId, customerName: customerName.trim(), docs: analysisDocs, verdict: r.verdict })
        if (sv.ok) {
          setSaveMsg('AI 총평을 저장본에 반영했습니다.')
          const l = await listBAAnalyses()
          if (l.ok) setSaved(l.items)
        }
      }
    } else setVerdictMsg(r.disabled ? 'AI 총평 기능이 아직 켜지지 않았습니다. 대표님께 문의해 주세요.' : r.error || '총평에 실패했습니다.')
    setVerdictBusy(false)
  }

  const doSave = async (): Promise<void> => {
    if (analysisDocs.length === 0 || saveBusy) return
    const name = customerName.trim()
    if (!name) {
      setSaveMsg('고객 이름을 입력하거나 고객을 선택해 주세요.')
      return
    }
    setSaveBusy(true)
    setSaveMsg(undefined)
    const r = await saveBAAnalysis({ id: currentId, customerId, customerName: name, docs: analysisDocs, verdict })
    if (r.ok) {
      setCurrentId(r.id)
      setSaveMsg(verdict ? '고객에 저장했습니다 (AI 총평 포함).' : '고객에 저장했습니다.')
      const s = await listBAAnalyses()
      if (s.ok) setSaved(s.items)
    } else {
      setSaveMsg(r.error || '저장에 실패했습니다. 로그인 상태를 확인해 주세요.')
    }
    setSaveBusy(false)
  }

  const pendingCount = items.filter((it) => it.status === 'pending' || it.status === 'error').length

  /** 보장분석표 결과 → 설계 요청서로 보내기 (고객·부족 보장·AI 총평 요약을 프리필). */
  const sendPlanRequest = (): void => {
    const matchedCustomer = customers.find((c) => c.id === customerId) ?? getHubCustomer() ?? undefined
    const planCats: string[] = []
    for (const r of removed) {
      const mapped = BA_TO_PLAN_CATEGORY[r.category]
      if (mapped && !planCats.includes(mapped)) planCats.push(mapped)
    }
    const coverages: PlanCoverageItem[] = []
    for (const cat of planCats) {
      const g = COVERAGE_GROUPS.find((x) => x.category === cat)
      if (g) coverages.push({ name: g.items[0], amount: amountPresetsFor(cat).defaultAmount, category: cat })
    }
    const lines: string[] = []
    const nm = customerName.trim()
    lines.push(`보장분석표(이전→이후) 기준 설계 요청${nm ? ` — ${nm}` : ''}`)
    lines.push(`현재 월 ${fmtWon(ba.beforePremium)} → 이후 월 ${fmtWon(ba.afterPremium)} (${premiumDiff <= 0 ? '절감' : '증가'} ${fmtWon(Math.abs(premiumDiff))})`)
    if (removed.length > 0) lines.push(`이후 제안서에 없는 보장: ${removed.map((r) => r.category).join(', ')}`)
    if (added.length > 0) lines.push(`새로 채워진 보장: ${added.map((r) => r.category).join(', ')}`)
    if (verdict?.summary) lines.push(`AI 총평: ${verdict.summary}`)
    if (verdict?.recommendation) lines.push(`추천: ${verdict.recommendation}`)
    setPlanRequestPrefill({
      customer: matchedCustomer,
      insuranceKind: '종합건강보험',
      coverages,
      extraRequest: lines.join('\n'),
      includeMedical: Boolean(matchedCustomer?.medicalHistory),
      medicalNotes: matchedCustomer?.medicalHistory ?? undefined
    })
    navigate({ name: 'plan-request' })
  }

  // 막대그래프·변화강조용 파생값
  const rowsVis = useMemo(() => ba.rows.filter((r) => !SPLIT_TAB_NOTE[r.category]).map((r) => ({ row: r, beforeSum: rowSums(r).before, afterSum: rowSums(r).after })), [ba])
  const maxSum = useMemo(() => Math.max(1, ...rowsVis.flatMap((v) => [v.beforeSum, v.afterSum])), [rowsVis])
  const added = ba.rows.filter((r) => r.before.length === 0 && r.after.length > 0)
  const removed = ba.rows.filter((r) => r.before.length > 0 && r.after.length === 0)

  const planColor = (i: number): string => PLAN_COLORS[i % PLAN_COLORS.length]

  // AI 총평 카드 (단일안·회사별 비교 공통)
  const verdictCard = (
    <Card title="AI 총평 — 어디가 싸고 어디가 좋은지" icon={<Sparkles className="h-4 w-4 text-[#2272eb]" />}>
      <div className="space-y-2.5 p-1 text-[#0e1e3a]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void runVerdict()}
            disabled={verdictBusy}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#2272eb] px-4 py-2 text-[13px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
          >
            {verdictBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {verdictBusy ? '비교 중… (20~40초)' : verdict ? '총평 다시 받기' : 'AI 총평 받기'}
          </button>
          <span className="text-[11px] font-medium text-[#64748b]">읽어낸 담보·금액만으로 비교합니다. 고객 이름·파일은 보내지 않습니다.</span>
        </div>
        {verdictMsg ? (
          <div className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] font-semibold text-[#92400e]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {verdictMsg}
          </div>
        ) : null}
        {verdict ? (
          <div className="space-y-2.5">
            {verdict.summary ? <p className="text-[14px] font-bold leading-relaxed text-[#0e1e3a]">{verdict.summary}</p> : null}
            <div className="flex flex-wrap gap-1.5">
              {verdict.cheapest ? <span className="rounded-full bg-[#d1fae5] px-2.5 py-1 text-[12px] font-bold text-[#065f46]">보험료 최저 · {verdict.cheapest}</span> : null}
              {verdict.bestCoverage ? <span className="rounded-full bg-[#e0f2fe] px-2.5 py-1 text-[12px] font-bold text-[#075985]">보장 우세 · {verdict.bestCoverage}</span> : null}
            </div>
            {verdict.recommendation ? (
              <div className="rounded-xl border border-[#b3d4ff] bg-[#e8f3ff] px-3 py-2.5">
                <div className="mb-0.5 text-[11px] font-extrabold text-[#1b64da]">추천</div>
                <p className="text-[13px] font-semibold leading-relaxed text-[#0e1e3a]">{verdict.recommendation}</p>
              </div>
            ) : null}
            {verdict.plans.length > 0 ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {verdict.plans.map((p) => (
                  <div key={p.label} className="rounded-xl border border-[#e2e8f0] bg-white p-2.5">
                    <div className="mb-1.5 text-[13px] font-extrabold text-[#0e1e3a]">{p.label || '안'}</div>
                    {p.pros.map((t, i) => (
                      <div key={`p${i}`} className="flex items-start gap-1 text-[12px] leading-relaxed text-[#065f46]">
                        <PlusCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> <span>{t}</span>
                      </div>
                    ))}
                    {p.cons.map((t, i) => (
                      <div key={`c${i}`} className="flex items-start gap-1 text-[12px] leading-relaxed text-[#be123c]">
                        <MinusCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> <span>{t}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ) : null}
            {verdict.cautions.length > 0 ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2">
                <div className="mb-0.5 text-[11px] font-extrabold text-[#92400e]">확인할 점</div>
                {verdict.cautions.map((t, i) => (
                  <div key={i} className="text-[12px] font-semibold leading-relaxed text-[#92400e]">· {t}</div>
                ))}
              </div>
            ) : null}
            <p className="text-[11px] text-[#94a3b8]">AI 총평은 참고용입니다. 납입기간·갱신 여부 등 세부 조건은 제안서 원문으로 확인하세요.</p>
          </div>
        ) : null}
      </div>
    </Card>
  )

  // 실비 줄 — 누른 칸(이전=-1, 회사안=index)의 가입 당시 약관을 보여 준다
  const openSilson = (row: { before: CellItem[]; plans: CellItem[][] }, which: number): void => {
    const entries: SilsonEntry[] = []
    let initial = 0
    const push = (title: string, cells: CellItem[], me: number): void => {
      if (!cells.length) return
      const d = silsonDetail(cells)
      if (me === which) initial = entries.length
      entries.push({ title, gen: isSilsonGen(d.gen) ? d.gen : null, contractDate: d.contractDate, items: d.items })
    }
    push('이전(기존)', row.before, -1)
    row.plans.forEach((cells, i) => push(cmp.plans[i]?.label || `${i + 1}안`, cells, i))
    if (entries.length) setSilsonModal({ entries, initial })
  }

  // 입원비 — 병원·병실·간병 방식별 "입원 시 하루 받는 총액" (특약 금액 나열이 아니라 상황별 합계)
  const inpRow = cmp.rows.find((r) => r.category === '입원비')
  const planDaily = inpRow ? cmp.plans.map((p, i) => ({ id: p.id, label: p.label, color: planColor(i), table: buildDailyTable(inpRow.plans[i] ?? []), unparsed: unparsedDailyItems(inpRow.plans[i] ?? []), kind: 'plan' as const })) : []
  const dailyCols = inpRow
    ? [
        ...(cmp.hasBefore ? [{ id: 'before', label: '이전(기존)', color: '#475569', table: buildDailyTable(inpRow.before), unparsed: unparsedDailyItems(inpRow.before), kind: 'before' as const }] : []),
        ...planDaily,
        ...(planDaily.length >= 2 ? [{ id: 'sum', label: `선택 ${planDaily.length}개사 합계`, color: '#0e1e3a', table: sumDailyTables(planDaily.map((c) => c.table)), unparsed: [], kind: 'sum' as const }] : [])
      ]
    : []
  const showDaily = dailyCols.some((c) => hasDailyData(c.table) || c.unparsed.length > 0)
  const man = (n: number): string => `${n.toLocaleString('ko-KR')}만원`
  type RoomKey = 'ward' | 'room23' | 'room1'
  const roomTotal = (c: DailyCell, room: RoomKey): number => c.base + (room === 'room1' ? c.room1 : room === 'room23' ? c.room23 : 0)
  // 한 칸에 숫자 하나 — 간병 방식은 위 버튼으로 고른다.
  // 해당 병실·간병 담보가 없는 회사는 그 상황에서도 가진 담보만큼만 받으므로 총액은 그대로 계산한다.
  type DailyRowKind = RoomKey | 'icu' | 'late'
  const careAdd = (c: DailyCell): number => (dailyCare === 'caregiver' ? c.caregiver : dailyCare === 'integrated' ? c.integrated : 0)
  const rowValue = (c: DailyCell, kind: DailyRowKind): number => {
    if (kind === 'icu') return c.icu > 0 ? c.base + c.icu : 0
    if (kind === 'late') return c.late
    return roomTotal(c, kind) + careAdd(c)
  }
  // ── 표 공통 모양 (2026-12-17) — 모든 탭이 같은 머리줄 색·글자 크기·빈칸 표시를 쓴다 ──
  //   머리줄: 구분=남색 / 이전=회색 / 회사안=초록 / 합계=남색+금색.  값: 이전=회색, 회사안=진초록.  빈칸='없음'
  const TH = { first: 'bg-[#334155] text-white', before: 'bg-[#475569] text-white', plan: 'bg-[#047857] text-white', sum: 'bg-[#2272eb] text-white' } as const
  const thOf = (kind: string): string => (kind === 'before' ? TH.before : kind === 'sum' ? TH.sum : TH.plan)
  const valColor = (kind: string): string => (kind === 'before' ? '#475569' : kind === 'sum' ? '#92400e' : '#065f46')
  const emptyCell = <span className={['font-medium text-[#94a3b8]', isMobile ? 'text-[11px]' : 'text-[13px]'].join(' ')}>없음</span>
  const BEST_BADGE = <span className="rounded-full bg-[#d1fae5] px-1.5 py-0.5 text-[10px] font-extrabold text-[#065f46]">최고</span>

  const dailyCellView = (c: DailyCell, kind: DailyRowKind, color: string, best: boolean, strong: boolean): JSX.Element => {
    const v = rowValue(c, kind)
    if (v <= 0) return emptyCell
    // 폰: 칸이 좁으므로 숫자만(단위 '만'), 최고는 칸 배경색으로 표시
    if (isMobile) return <span className={['whitespace-nowrap font-extrabold', dailyCols.length >= 6 ? 'text-[11px]' : strong ? 'text-[13px]' : 'text-[12px]'].join(' ')} style={{ color }}>{v.toLocaleString('ko-KR')}만</span>
    const noCare = kind !== 'icu' && kind !== 'late' && dailyCare !== 'none' && careAdd(c) === 0
    return (
      <div className="flex flex-wrap items-center justify-end gap-1">
        {noCare ? <span className="text-[10px] font-semibold text-[#94a3b8]">간병 담보 없음</span> : null}
        {best ? BEST_BADGE : null}
        <span className="text-[15px] font-extrabold" style={{ color }}>{man(v)}</span>
      </div>
    )
  }
  // 폰: 가로 스크롤 없이 화면 폭에 맞춘다(병원·병실을 한 칸에, 회사 칸은 균등 분할)
  const dailyGrid = { gridTemplateColumns: isMobile ? `62px repeat(${Math.max(1, dailyCols.length)}, minmax(0, 1fr))` : `104px 98px repeat(${Math.max(1, dailyCols.length)}, minmax(132px, 1fr))` }
  const dailyRows = HOSPITAL_TYPES.flatMap((h) => {
    const cells = dailyCols.map((c) => c.table[dailyCause][h])
    const has23 = cells.some((c) => c.room23 > 0)
    const has1 = cells.some((c) => c.room1 > 0)
    const rooms: { room: DailyRowKind; label: string }[] = [{ room: 'ward', label: has23 || has1 ? '기본(다인실)' : '입원' }]
    if (has23) rooms.push({ room: 'room23', label: '2~3인실' })
    if (has1) rooms.push({ room: 'room1', label: '1인실' })
    if (cells.some((c) => c.icu > 0)) rooms.push({ room: 'icu', label: '중환자실' })
    // 181일 이후에만 나오는 담보는 표에 넣지 않는다(대표 요청)
    return rooms.map((r, idx) => ({ h, ...r, first: idx === 0 }))
  })
  const dailyCard = showDaily ? (
    <div>
      <div className="space-y-2 text-[#0e1e3a]">
        <div className="inline-flex overflow-hidden rounded-lg border border-[#cbd5e1]">
          {(['질병', '상해'] as DailyCause[]).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setDailyCause(c)}
              className={['px-3 py-1 text-[12px] font-bold transition', dailyCause === c ? 'bg-[#2272eb] text-white' : 'bg-white text-[#64748b] hover:bg-[#f1f5f9]'].join(' ')}
            >
              {c}으로 입원
            </button>
          ))}
        </div>
        <div className={[isMobile ? 'mt-1.5 flex w-fit' : 'ml-2 inline-flex align-top', 'overflow-hidden rounded-lg border border-[#cbd5e1]'].join(' ')}>
          {([['none', '간병 없음'], ['caregiver', '간병인 사용'], ['integrated', '간호간병통합병동']] as const).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setDailyCare(k)}
              className={['whitespace-nowrap py-1 font-bold transition', isMobile ? 'px-2 text-[11px]' : 'px-3 text-[12px]', dailyCare === k ? 'bg-[#2272eb] text-white' : 'bg-white text-[#64748b] hover:bg-[#f1f5f9]'].join(' ')}
            >
              {isMobile && k === 'integrated' ? '통합간병' : label}
            </button>
          ))}
        </div>
        {dailyCols.some((c) => hasDailyData(c.table)) ? (
        <div className={isMobile ? '' : 'overflow-x-auto'}>
          <div className={[isMobile ? 'w-full' : 'min-w-max', 'overflow-hidden rounded-xl border border-[#e2e8f0] bg-white'].join(' ')}>
            <div className={['grid font-extrabold', isMobile ? 'text-[11px]' : 'text-[13.5px]'].join(' ')} style={dailyGrid}>
              {isMobile ? (
                <div className={['border-r border-white/20 px-1 py-2', TH.first].join(' ')}>병원·병실</div>
              ) : (
                <>
                  <div className={['border-r border-white/20 px-2 py-2', TH.first].join(' ')}>병원</div>
                  <div className={['border-r border-white/20 px-2 py-2', TH.first].join(' ')}>병실</div>
                </>
              )}
              {dailyCols.map((c) => (
                <div
                  key={c.id}
                  className={['border-r border-white/20 last:border-r-0', isMobile ? 'break-all px-0.5 py-2 text-center leading-tight' : 'truncate px-2 py-2 text-center', thOf(c.kind)].join(' ')}
                >
                  {isMobile ? (c.kind === 'sum' ? '합계' : c.kind === 'before' ? '이전' : shortInsurer(c.label)) : c.label}
                </div>
              ))}
            </div>
            {dailyRows.map((r) => {
              const planTotals = dailyCols.filter((c) => c.kind === 'plan').map((c) => rowValue(c.table[dailyCause][r.h], r.room))
              const top = planTotals.length ? Math.max(...planTotals) : 0
              const showBest = planTotals.length >= 2 && top > 0 && planTotals.some((n) => n !== top)
              return (
                <div key={`${r.h}-${r.room}`} className={['grid border-[#e2e8f0]', r.first ? 'border-t-2' : 'border-t'].join(' ')} style={dailyGrid}>
                  {isMobile ? (
                    <div className="border-r border-[#e2e8f0] px-1 py-1.5 leading-tight">
                      {r.first ? <div className="text-[10px] font-extrabold text-[#0e1e3a]">{r.h}</div> : null}
                      <div className={['text-[10px] font-bold', r.room === 'icu' || r.room === 'late' ? 'text-[#94a3b8]' : 'text-[#475569]'].join(' ')}>{r.label}</div>
                    </div>
                  ) : (
                    <>
                      <div className="border-r border-[#e2e8f0] px-2 py-2 text-[14px] font-extrabold text-[#0e1e3a]">{r.first ? r.h : ''}</div>
                      <div className={['border-r border-[#e2e8f0] px-2 py-2 text-[13.5px] font-bold', r.room === 'icu' || r.room === 'late' ? 'text-[#94a3b8]' : 'text-[#475569]'].join(' ')}>{r.label}</div>
                    </>
                  )}
                  {dailyCols.map((c) => {
                    const cell = c.table[dailyCause][r.h]
                    const isBest = c.kind === 'plan' && showBest && rowValue(cell, r.room) === top
                    return (
                      <div
                        key={c.id}
                        className={['border-r border-[#e2e8f0] last:border-r-0', isMobile ? 'flex items-end justify-center px-0.5 py-1.5 text-center' : 'px-2 py-2 text-right', c.kind === 'sum' ? 'bg-[#fffbeb]' : isMobile && isBest ? 'bg-[#d1fae5]' : ''].join(' ')}
                      >
                        {dailyCellView(cell, r.room, valColor(c.kind), c.kind === 'plan' && showBest && rowValue(cell, r.room) === top, c.kind === 'sum')}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>
        ) : (
          <p className="text-[12px] font-semibold text-[#64748b]">일반 입원일당 담보가 없습니다.</p>
        )}
        {dailyCols.some((c) => c.unparsed.length > 0) ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold leading-relaxed text-[#92400e]">
            <div className="font-extrabold">표에 넣지 않은 입원 담보 (자동차·교통사고 한정이거나, 하루 금액이 아니거나, 금액을 못 읽음)</div>
            {dailyCols
              .filter((c) => c.unparsed.length > 0)
              .map((c) => (
                <div key={c.id}>
                  · {c.label}: {c.unparsed.map((u) => `${u.label} ${u.amountManwon ? man(u.amountManwon) : u.amountText || '금액 미확인'}`).join(' / ')}
                </div>
              ))}
          </div>
        ) : null}
        <p className="text-[11px] leading-relaxed text-[#94a3b8]">
          {isMobile ? '초록 칸 = 회사안 중 가장 큰 금액. ' : ''}각 칸 = 그 병원·병실에 입원했을 때 하루에 받는 총액(기본 입원일당 + 해당 병실 일당 + 위에서 고른 간병 방식). 중환자실 줄은 간병 방식과 무관합니다. 181일 이후에만 나오는 담보는 넣지 않았습니다. ‘합계’ 열은 체크한 회사를 모두 함께 가입했을 때입니다. 상급종합병원은 종합병원 담보도 함께 받는 것으로 계산했고, 지급 한도일수(30일·180일 등)는 약관으로 확인하세요.
        </p>
      </div>
    </div>
  ) : null


  // 종류별 표 공통 — 열(이전·회사별) 만들기 / 표 그리기 (수술비·상해골절이 함께 쓴다)
  type SplitCol = { id: string; label: string; color: string; kind: 'before' | 'plan'; items: CellItem[] }
  const splitColsFor = (category: string): SplitCol[] => {
    const row = cmp.rows.find((r) => r.category === category)
    if (!row) return []
    return [
      ...(cmp.hasBefore ? [{ id: 'before', label: '이전(기존)', color: '#475569', kind: 'before' as const, items: row.before }] : []),
      ...cmp.plans.map((p, i) => ({ id: p.id, label: p.label, color: planColor(i), kind: 'plan' as const, items: row.plans[i] ?? [] }))
    ]
  }
  const splitAmount = (n: number): string => (isMobile ? fmtManwon(n).replace(/원$/, '') : fmtManwon(n))
  const splitCard = (title: string, firstCol: string, cols: SplitCol[], rows: SplitRow[], groups: Record<string, string>, note: string, extra?: { top?: JSX.Element; bottom?: JSX.Element | null }): JSX.Element | null => {
    if (rows.length === 0) return null
    const planIdx = cols.flatMap((c, i) => (c.kind === 'plan' ? [i] : []))
    const showSum = planIdx.length >= 2
    const grid = {
      gridTemplateColumns: isMobile
        ? `92px repeat(${Math.max(1, cols.length + (showSum ? 1 : 0))}, minmax(0, 1fr))`
        : `230px repeat(${Math.max(1, cols.length + (showSum ? 1 : 0))}, minmax(120px, 1fr))`
    }
    return (
    <div data-kind-title={title}>
      <div className="space-y-2 text-[#0e1e3a]">
        {extra?.top ?? null}
        <div className={isMobile ? '' : 'overflow-x-auto'}>
          <div className={[isMobile ? 'w-full' : 'min-w-max', 'overflow-hidden rounded-xl border border-[#e2e8f0] bg-white'].join(' ')}>
            <div className={['grid font-extrabold', isMobile ? 'text-[11px]' : 'text-[13.5px]'].join(' ')} style={grid}>
              <div className={['border-r border-white/20', TH.first, isMobile ? 'px-1 py-2' : 'px-2 py-2'].join(' ')}>{firstCol}</div>
              {cols.map((c) => (
                <div
                  key={c.id}
                  className={['border-r border-white/20 last:border-r-0', thOf(c.kind), isMobile ? 'break-all px-0.5 py-2 text-center leading-tight' : 'truncate px-2 py-2 text-center'].join(' ')}
                >
                  {isMobile ? (c.kind === 'before' ? '이전' : shortInsurer(c.label)) : c.label}
                </div>
              ))}
              {showSum ? (
                <div className={[TH.sum, isMobile ? 'px-0.5 py-2 text-center' : 'truncate px-2 py-2 text-center'].join(' ')}>
                  {isMobile ? '합계' : `선택 ${planIdx.length}개사 합계`}
                </div>
              ) : null}
            </div>
            {rows.map((r, idx) => {
              const planVals = planIdx.map((i) => r.values[i])
              const top = planVals.length ? Math.max(...planVals) : 0
              const total = planVals.reduce((a, b) => a + b, 0)
              // 두 회사 이상이 가진 수술비에서 금액이 갈릴 때만 '최고' 표시
              const showBest = planVals.filter((n) => n > 0).length >= 2 && planVals.some((n) => n > 0 && n !== top)
              const newGroup = idx === 0 || rows[idx - 1].cause !== r.cause
              return (
                <div key={r.key}>
                  {newGroup ? (
                    <div className={['border-t-2 border-[#cbd5e1] bg-[#e8f3ff] font-extrabold text-[#1b64da]', isMobile ? 'px-1.5 py-1 text-[11px]' : 'px-2 py-1.5 text-[12.5px]'].join(' ')}>{groups[r.cause] ?? r.cause}</div>
                  ) : null}
                  <div className="grid border-t border-[#e2e8f0]" style={grid}>
                    <div className={['border-r border-[#e2e8f0] font-bold text-[#0e1e3a]', isMobile ? 'break-words px-1 py-1.5 text-[11px] leading-tight' : 'break-words px-2 py-2 text-[14px]'].join(' ')}>{r.label}</div>
                    {cols.map((c, i) => {
                      const v = r.values[i]
                      const isBest = c.kind === 'plan' && showBest && v === top
                      return (
                        <div
                          key={c.id}
                          className={['border-r border-[#e2e8f0] last:border-r-0', isMobile ? 'flex items-center justify-center px-0.5 py-1.5 text-center' : 'px-2 py-2 text-right', isMobile && isBest ? 'bg-[#d1fae5]' : ''].join(' ')}
                        >
                          {v > 0 ? (
                            <span className="inline-flex flex-wrap items-center justify-end gap-1">
                              {!isMobile && isBest ? BEST_BADGE : null}
                              <span className={['whitespace-nowrap font-extrabold', isMobile ? 'text-[11px]' : 'text-[15px]'].join(' ')} style={{ color: valColor(c.kind) }}>{splitAmount(v)}</span>
                            </span>
                          ) : (
                            emptyCell
                          )}
                        </div>
                      )
                    })}
                    {showSum ? (
                      <div className={['bg-[#fffbeb]', isMobile ? 'flex items-center justify-center px-0.5 py-1.5 text-center' : 'px-2 py-2 text-right'].join(' ')}>
                        {total > 0 ? (
                          <span className={['whitespace-nowrap font-extrabold text-[#92400e]', isMobile ? 'text-[11px]' : 'text-[15px]'].join(' ')}>{splitAmount(total)}</span>
                        ) : (
                          emptyCell
                        )}
                      </div>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
        {extra?.bottom ?? null}
        <p className="text-[11px] leading-relaxed text-[#94a3b8]">
          {isMobile ? '초록 칸 = 회사안 중 가장 큰 금액. ' : ''}{note}
        </p>
      </div>
    </div>
    )
  }

  // 간병인 — 간병인사용 일당·간호간병통합 일당만 따로, 병원별로 본다. (181일 이후 담보는 무시)
  const careSrc = dailyCols.filter((c) => c.kind !== 'sum')
  const careCols: SplitCol[] = careSrc.map((c) => ({ id: c.id, label: c.label, color: c.color, kind: c.kind === 'before' ? ('before' as const) : ('plan' as const), items: [] }))
  const careRows = buildCareRows(careSrc.map((c) => c.table), dailyCause)
  // 질병·상해 어느 쪽이든 간병 담보가 있으면 탭을 보여 준다
  const showCare = careSrc.length > 0 && (['질병', '상해'] as DailyCause[]).some((cause) => buildCareRows(careSrc.map((c) => c.table), cause).length > 0)
  const careExcluded = careSrc.map((c) => ({ id: c.id, label: c.label, items: c.unparsed.filter((u) => /간병/.test(u.label)) })).filter((c) => c.items.length > 0)
  const careCauseToggle = (
    <div className="inline-flex overflow-hidden rounded-lg border border-[#cbd5e1]">
      {(['질병', '상해'] as DailyCause[]).map((c) => (
        <button
          key={c}
          type="button"
          onClick={() => setDailyCause(c)}
          className={['px-3 py-1 text-[12px] font-bold transition', dailyCause === c ? 'bg-[#2272eb] text-white' : 'bg-white text-[#64748b] hover:bg-[#f1f5f9]'].join(' ')}
        >
          {c}으로 입원
        </button>
      ))}
    </div>
  )
  const careNote =
    '하루에 받는 금액입니다(간병인 사용 일당과 간호·간병통합서비스 일당은 같은 날 함께 받을 수 없어 따로 봅니다). 금액이 같은 병원은 한 줄로 묶었습니다. 181일 이후에만 나오는 담보는 넣지 않았습니다. ‘합계’ 열은 체크한 회사를 모두 함께 가입했을 때입니다. 하루 사용시간 조건(6시간·8시간 이상)과 지급 한도일수는 약관으로 확인하세요.'
  const careCard = showCare ? (
    careRows.length > 0 ? (
      splitCard('간병인 — 병원별 하루 얼마 받나', '병원', careCols, careRows, { caregiver: '간병인 사용 일당', integrated: '간호·간병통합서비스 일당' }, careNote, {
        top: careCauseToggle,
        bottom:
          careExcluded.length > 0 ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold leading-relaxed text-[#92400e]">
              <div className="font-extrabold">표에 넣지 않은 간병 담보 (간병인사용 일당이 아닌 간병인지원·비용지원 등)</div>
              {careExcluded.map((c) => (
                <div key={c.id}>
                  · {c.label}: {c.items.map((u) => `${u.label} ${u.amountManwon ? fmtManwon(u.amountManwon) : u.amountText || '금액 미확인'}`).join(' / ')}
                </div>
              ))}
            </div>
          ) : null
      })
    ) : (
      <div>
        <div className="space-y-2 text-[#0e1e3a]">
          {careCauseToggle}
          <p className="text-[13px] font-semibold text-[#64748b]">{dailyCause}으로 입원했을 때 받는 간병인 사용 일당·간호간병통합 일당이 없습니다.</p>
        </div>
      </div>
    )
  ) : null

  // 수술비 — 종류별(질병/상해 × 일반·1~5종·N대)로 나눠 본다. 한꺼번에 더하지 않는다.
  const surgCols = splitColsFor('수술비')
  const surgRows = buildSurgeryRows(surgCols.map((c) => c.items))
  const showSurgery = surgRows.length > 0
  const surgeryCard = splitCard(
    '수술비 — 종류별로 얼마 받나',
    '수술 종류',
    surgCols,
    surgRows,
    { 질병: '질병 수술', 상해: '상해 수술', 기타: '그 밖의 수술' },
    '같은 종류의 수술비끼리만 한 줄로 비교합니다(1종과 5종, 116대 수술비 Ⅰ~Ⅵ처럼 서로 다른 수술에 나오는 금액은 더하지 않습니다). ‘합계’ 열은 체크한 회사를 모두 함께 가입했을 때 그 수술 한 번에 받는 금액입니다. 지급 횟수·감액 조건은 약관으로 확인하세요.'
  )

  // 상해골절 — 골절·화상·창상 종류별로 나눠 본다. 한꺼번에 더하지 않는다.
  const fracCols = splitColsFor('상해골절')
  const fracRows = buildSplitRows(fracCols.map((c) => c.items), classifyFracture)
  const showFracture = fracRows.length > 0
  const fractureCard = splitCard(
    '골절·화상 — 종류별로 얼마 받나',
    '보장 종류',
    fracCols,
    fracRows,
    { 골절: '골절', 화상: '화상', 창상: '창상(봉합)', 기타: '그 밖의 상해' },
    '같은 종류끼리만 한 줄로 비교합니다(골절진단비·골절수술비·깁스·화상진단비처럼 서로 다른 상황에 나오는 금액은 더하지 않습니다). ‘합계’ 열은 체크한 회사를 모두 함께 가입했을 때입니다. 치아파절 포함 여부·지급 횟수 등은 약관으로 확인하세요.'
  )

  // 진단비·항암치료 — 암/유사암/뇌혈관/심장/항암 종류별로 나눠 본다. 한꺼번에 더하지 않는다.
  const diagCols: SplitCol[] = [
    ...(cmp.hasBefore ? [{ id: 'before', label: '이전(기존)', color: '#475569', kind: 'before' as const, items: [] }] : []),
    ...cmp.plans.map((p, i) => ({ id: p.id, label: p.label, color: planColor(i), kind: 'plan' as const, items: [] }))
  ]
  const diagItemsFor = (pick: (r: (typeof cmp.rows)[number]) => CellItem[]): { label: string; amountManwon: number | null; category: DiagnosisCategory }[] =>
    DIAGNOSIS_CATEGORIES.flatMap((category) => {
      const r = cmp.rows.find((x) => x.category === category)
      return r ? pick(r).map((c) => ({ label: c.label, amountManwon: c.amountManwon, category })) : []
    })
  const diagRows = buildDiagnosisRows([...(cmp.hasBefore ? [diagItemsFor((r) => r.before)] : []), ...cmp.plans.map((_, i) => diagItemsFor((r) => r.plans[i] ?? []))])
  const showDiagnosis = diagRows.length > 0
  const diagnosisCard = splitCard(
    '진단비·항암치료 — 종류별로 얼마 받나',
    '보장 종류',
    diagCols,
    diagRows,
    DIAGNOSIS_GROUP_LABEL,
    '같은 종류끼리만 한 줄로 비교합니다(뇌혈관질환진단비와 뇌출혈진단비, 암진단비와 고액암진단비, 표적항암약물과 항암방사선처럼 보장 범위가 다른 금액은 더하지 않습니다). 조건이 붙은 담보(특정·재진단·부위 한정 등)는 담보명 그대로 한 줄씩 나옵니다. ‘합계’ 열은 체크한 회사를 모두 함께 가입했을 때입니다. 감액 기간·지급 횟수는 약관으로 확인하세요.'
  )

  // 보장 종합 — 종합 제안서를 회사별로 한눈에 (한 칸에 숫자 하나, 누르면 담보 목록)
  // 담보 상세도 보장분석표와 같은 기준(KB 합계 줄·숨김 담보 제외, 표준 분야)으로 — 표에 없는 담보가 끌려오지 않게
  const ovCmp = useMemo(() => canonComparison(cmp), [cmp])
  const overview = useMemo(() => buildCoverageOverview(ovCmp), [ovCmp])
  const [openCat, setOpenCat] = useState<string | null>(null)
  const ovCell = (c: { sum: number; count: number }, mode: 'sum' | 'count', best: boolean, lostVsBefore: boolean, color: string): JSX.Element => {
    if (c.count === 0) return lostVsBefore ? <span className={['font-extrabold text-[#be123c]', isMobile ? 'text-[11px]' : 'text-[13px]'].join(' ')}>없음 (빠짐)</span> : emptyCell
    if (mode === 'count' || c.sum <= 0) return <span className={['font-bold text-[#334155]', isMobile ? 'text-[11px]' : 'text-[13.5px]'].join(' ')}>담보 {c.count}개</span>
    return (
      <span className="inline-flex flex-wrap items-center gap-1">
        {best ? BEST_BADGE : null}
        <span className={['font-extrabold', isMobile ? 'text-[12px]' : 'text-[15px]'].join(' ')} style={{ color }}>{fmtManwon(c.sum)}</span>
      </span>
    )
  }
  const ovCols = { gridTemplateColumns: `170px repeat(${cmp.plans.length + (cmp.hasBefore ? 1 : 0)}, minmax(104px, 1fr))` }
  const overviewCard = (
    <Card title="담보 상세 — 보장별로 무엇에 가입했나" icon={<ArrowRightLeft className="h-4 w-4 text-[#2272eb]" />}>
      <div className="space-y-2 p-1 text-[#0e1e3a]">
        {/* 회사별 한 줄 요약 */}
        <div className="flex flex-wrap gap-1.5">
          {cmp.plans.map((p, i) => (
            <div key={p.id} className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] px-2.5 py-1.5 text-[12px]">
              <span className="font-extrabold" style={{ color: planColor(i) }}>{p.label || '회사 미상'}</span>
              <span className="ml-1.5 font-semibold text-[#334155]">
                {p.premium > 0 ? `월 ${p.premium.toLocaleString()}원 · ` : ''}최고 {overview.plans[i].bestCount}개
                {overview.plans[i].missing.length ? ` · 없는 보장 ${overview.plans[i].missing.length}개` : ''}
              </span>
            </div>
          ))}
        </div>
        {overview.rows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#cbd5e1] bg-[#f8fafc] px-3 py-6 text-center text-[13px] text-[#64748b]">읽어낸 담보가 없습니다.</div>
        ) : isMobile ? (
          // 폰: 카테고리마다 회사를 아래로 쌓는다
          <div className="space-y-2">
            {overview.rows.map((row) => {
              const src = ovCmp.rows.find((r) => r.category === row.category)
              const open = openCat === row.category
              return (
                <div key={row.category} className="overflow-hidden rounded-xl border border-[#e2e8f0] bg-white">
                  <button type="button" onClick={() => setOpenCat(open ? null : row.category)} className="flex w-full items-center justify-between bg-[#e8f3ff] px-2.5 py-1.5 text-left text-[12px] font-extrabold text-[#0e1e3a]">
                    {row.category}
                    <span className="text-[10px] font-bold text-[#2272eb]">{open ? '담보 접기' : '담보 보기'}</span>
                  </button>
                  {cmp.hasBefore ? (
                    <div className="flex items-center justify-between gap-2 border-t border-[#e2e8f0] px-2.5 py-1.5">
                      <span className="text-[11px] font-extrabold text-[#475569]">이전(기존)</span>
                      {ovCell(row.before, row.mode, false, false, valColor('before'))}
                    </div>
                  ) : null}
                  {row.plans.map((c, i) => (
                    <div key={cmp.plans[i].id} className="border-t border-[#e2e8f0] px-2.5 py-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-[11px] font-extrabold text-[#047857]">{cmp.plans[i].label}</span>
                        {ovCell(c, row.mode, row.best.includes(i), row.before.count > 0, valColor('plan'))}
                      </div>
                      {open && src ? (
                        <div className="mt-1 space-y-0.5">
                          {src.plans[i].map((x, k) => (
                            <div key={k} className="flex items-baseline justify-between gap-1.5 text-[11px]">
                              <span className="min-w-0 flex-1 break-words text-[#475569]">{x.label}</span>
                              <span className="shrink-0 font-bold text-[#334155]">{cellAmountLabel(x)}</span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <div className="min-w-max overflow-hidden rounded-xl border border-[#e2e8f0] bg-white">
              <div className="grid text-[13.5px] font-extrabold" style={ovCols}>
                <div className={['border-r border-white/20 px-2 py-2', TH.first].join(' ')}>보장</div>
                {cmp.hasBefore ? <div className={['border-r border-white/20 px-2 py-2 text-center', TH.before].join(' ')}>이전(기존)</div> : null}
                {cmp.plans.map((p) => (
                  <div key={p.id} className={['truncate border-r border-white/20 px-2 py-2 text-center last:border-r-0', TH.plan].join(' ')} title={p.label}>{isMobile ? shortInsurer(p.label) : p.label}</div>
                ))}
              </div>
              <div className="grid border-b border-[#e2e8f0] bg-[#f8fafc]" style={ovCols}>
                <div className="px-2 py-2 text-[14px] font-extrabold text-[#0e1e3a]">월 보험료</div>
                {cmp.hasBefore ? <div className="px-2 py-2 text-right text-[14px] font-bold text-[#475569]">{cmp.beforePremium > 0 ? `${cmp.beforePremium.toLocaleString()}원` : '—'}</div> : null}
                {cmp.plans.map((p) => (
                  <div key={p.id} className="px-2 py-2 text-right text-[14px] font-bold text-[#065f46]">
                    {p.premium > 0 ? `${p.premium.toLocaleString()}원` : '—'}
                    {minPremium > 0 && p.premium === minPremium ? <span className="ml-1 rounded-full bg-[#d1fae5] px-1.5 py-0.5 text-[10px] font-extrabold text-[#065f46]">최저</span> : null}
                  </div>
                ))}
              </div>
              {overview.rows.map((row) => {
                const src = ovCmp.rows.find((r) => r.category === row.category)
                const open = openCat === row.category
                return (
                  <div key={row.category} className="border-b border-[#e2e8f0] last:border-b-0">
                    <button type="button" onClick={() => setOpenCat(open ? null : row.category)} className={['grid w-full text-left hover:bg-[#f8fafc]', open ? 'bg-[#e8f3ff]' : ''].join(' ')} style={ovCols}>
                      <div className="px-2 py-2 text-[14px] font-extrabold text-[#0e1e3a]">
                        {row.category}
                        <span className="ml-1.5 whitespace-nowrap text-[11.5px] font-semibold text-[#1b64da]">{open ? '접기 ▾' : '담보 보기 ▸'}</span>
                      </div>
                      {cmp.hasBefore ? <div className="px-2 py-2 text-right">{ovCell(row.before, row.mode, false, false, valColor('before'))}</div> : null}
                      {row.plans.map((c, i) => (
                        <div key={cmp.plans[i].id} className="px-2 py-2 text-right">{ovCell(c, row.mode, row.best.includes(i), row.before.count > 0, valColor('plan'))}</div>
                      ))}
                    </button>
                    {open && src ? (
                      <div className="grid border-t border-[#e2e8f0] bg-[#f8fafc]" style={ovCols}>
                        <div className="px-2 py-2 text-[12px] font-semibold text-[#64748b]">
                          담보 목록
                          {row.category === '실손의료비' ? (
                            <button type="button" onClick={() => openSilson(src, cmp.hasBefore && src.before.length ? -1 : 0)} className="mt-1 block rounded-lg border border-[#b3d4ff] bg-[#e8f3ff] px-2 py-1 text-left text-[11.5px] font-bold text-[#1957c2]">
                              약관 상세 ›
                            </button>
                          ) : null}
                        </div>
                        {cmp.hasBefore ? (
                          <div className="space-y-0.5 px-2 py-2">
                            {src.before.map((x, k) => (
                              <div key={k} className="flex items-baseline justify-between gap-2 text-[12.5px] text-[#475569]"><span className="min-w-0 break-words">{x.label}</span><b className="shrink-0 text-[#0e1e3a]">{cellAmountLabel(x)}</b></div>
                            ))}
                          </div>
                        ) : null}
                        {src.plans.map((cells, i) => (
                          <div key={cmp.plans[i].id} className="space-y-0.5 px-2 py-2">
                            {cells.length === 0 ? emptyCell : null}
                            {cells.map((x, k) => (
                              <div key={k} className="flex items-baseline justify-between gap-2 text-[12.5px] text-[#475569]"><span className="min-w-0 break-words">{x.label}</span><b className="shrink-0 text-[#0e1e3a]">{cellAmountLabel(x)}</b></div>
                            ))}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </div>
        )}
        <p className="text-[12px] leading-5 text-[#64748b]">
          줄을 누르면 그 보장에 들어 있는 담보 이름과 금액이 펼쳐집니다. 진단비·입원비·수술비처럼 종류마다 보장 범위가 다른 것은 금액을 더하지 않고 담보 개수만 보여 주며, 금액은 ‘종류별 보기’ 탭에서 확인합니다.
        </p>
      </div>
    </Card>
  )

  // ── 탭 4개 (2026-12-17 대표 지시: 초보자도 쉽게) — 보장분석표 / AI 총평 / 종류별 보기 / 담보 상세 ──
  // 진단비·입원비·간병인·수술비·골절화상은 '종류별 보기' 한 화면에서 칸을 펼쳐 본다.
  const KINDS = [
    { key: 'diagnosis', name: '진단비', desc: '암·뇌·심장 등 진단을 받으면 한 번에 받는 돈', show: showDiagnosis, body: diagnosisCard },
    { key: 'daily', name: '입원비', desc: '병원·병실별로 입원하면 하루에 받는 돈', show: showDaily, body: dailyCard },
    { key: 'care', name: '간병인', desc: '간병인을 쓰거나 간호간병통합병동에 입원하면 하루에 받는 돈', show: showCare, body: careCard },
    { key: 'surgery', name: '수술비', desc: '수술 종류별로 수술할 때마다 받는 돈', show: showSurgery, body: surgeryCard },
    { key: 'fracture', name: '골절·화상', desc: '골절·화상 진단과 치료 때 받는 돈', show: showFracture, body: fractureCard }
  ].filter((k) => k.show && k.body)
  const tab: 'grid' | 'summary' | 'kinds' | 'detail' = resultTab === 'kinds' && KINDS.length === 0 ? 'summary' : resultTab
  const TAB_INFO: Record<typeof tab, { label: string; hint: string }> = {
    grid: { label: '보장분석표', hint: '현재 보험과 바꾼 뒤를 한 장으로 비교합니다. 고객에게 보여 주는 표입니다.' },
    summary: { label: 'AI 총평', hint: '보험료가 얼마나 달라지는지와, AI가 정리한 좋은 점·주의할 점을 봅니다.' },
    kinds: { label: '종류별 보기', hint: '진단비·입원비·수술비처럼 종류별로 얼마를 받는지 봅니다. 보고 싶은 칸을 눌러 펼치세요.' },
    detail: { label: '담보 상세', hint: '보장마다 어떤 담보에 얼마로 가입돼 있는지 원문 그대로 확인합니다.' }
  }
  // 결과가 없거나 판독 중이면 올리기 화면, 그 밖에는 누른 메뉴만
  const onFiles = !hasResult || filesOpen || analyzing
  const TAB_BTN = 'rounded-lg px-3.5 py-1.5 text-[13.5px] font-extrabold transition'
  const tabBar = (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1 rounded-2xl bg-[#f1f5f9] p-1 text-[#0e1e3a]">
        <button type="button" onClick={() => setFilesOpen(true)} className={[TAB_BTN, onFiles ? 'bg-white text-[#2272eb] shadow-sm' : 'text-[#475569] hover:text-[#0e1e3a]'].join(' ')}>
          증권 올리기
        </button>
        {(['grid', 'summary', ...(KINDS.length ? (['kinds'] as const) : []), 'detail'] as (typeof tab)[]).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => {
              setResultTab(k)
              setFilesOpen(false)
            }}
            className={[TAB_BTN, !onFiles && tab === k ? 'bg-white text-[#2272eb] shadow-sm' : 'text-[#475569] hover:text-[#0e1e3a]'].join(' ')}
          >
            {TAB_INFO[k].label}
          </button>
        ))}
        <span className="ml-auto">{resetButton}</span>
      </div>
    </div>
  )

  // 종류별 보기 — 칸을 눌러 펼친다 (처음에는 첫 칸만 열림)
  const kindsOpen = openKinds ?? new Set(KINDS.slice(0, 1).map((k) => k.key))
  const toggleKind = (key: string): void => {
    const next = new Set(kindsOpen)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setOpenKinds(next)
  }
  const kindsView = (
    <div className="space-y-2 text-[#0e1e3a]">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setOpenKinds(kindsOpen.size === KINDS.length ? new Set() : new Set(KINDS.map((k) => k.key)))}
          className="rounded-lg border border-[#cbd5e1] bg-white px-3 py-1.5 text-[12.5px] font-bold text-[#334155] hover:bg-[#f1f5f9]"
        >
          {kindsOpen.size === KINDS.length ? '모두 접기' : '모두 펼치기'}
        </button>
      </div>
      {KINDS.map((k) => {
        const open = kindsOpen.has(k.key)
        return (
          <section key={k.key} className="overflow-hidden rounded-[22px] border border-[#e2e8f0] bg-white text-[#0e1e3a]">
            <button type="button" onClick={() => toggleKind(k.key)} aria-expanded={open} className={['flex w-full items-center gap-3 px-4 py-3 text-left transition', open ? 'bg-[#f1f5f9]' : 'bg-white hover:bg-[#f8fafc]'].join(' ')}>
              <span className="min-w-0 flex-1">
                <span className="block text-[16px] font-black text-[#0e1e3a]">{k.name}</span>
                <span className="block text-[13px] font-medium text-[#475569]">{k.desc}</span>
              </span>
              <span className="shrink-0 rounded-full border border-[#cbd5e1] bg-white px-2.5 py-1 text-[12px] font-bold text-[#334155]">{open ? '접기' : '펼치기'}</span>
              {open ? <ChevronUp className="h-5 w-5 shrink-0 text-[#475569]" /> : <ChevronDown className="h-5 w-5 shrink-0 text-[#475569]" />}
            </button>
            {open ? <div className="border-t border-[#e2e8f0] p-3">{k.body}</div> : null}
          </section>
        )
      })}
    </div>
  )

  // 보장분석표(엑셀 모양 격자) — 고친 내용은 올린 문서 묶음별로 저장 (회사안을 빼도 유지)
  const gridKey = analysisDocs.map((d) => d.id).sort().join('|')
  const gridCard = <CoverageGridTable cmp={cmp} customerName={customerName} docsKey={gridKey} onRemovePlan={togglePlan} />

  const multiView = (
    <>
      {tab === 'grid' ? gridCard : null}
      {tab === 'summary' ? (
      <>
      {/* 월 보험료 — 회사별 */}
      <Card title={`월 보험료 비교 (${cmp.plans.length}개 회사안)`} icon={<ArrowRightLeft className="h-4 w-4 text-[#2272eb]" />}>
        <div className="grid grid-cols-1 gap-2 p-1 text-[#0e1e3a] sm:grid-cols-2 lg:grid-cols-3">
          {cmp.hasBefore ? (
            <div className="rounded-xl border border-[#e2e8f0] bg-[#f1f5f9] p-3">
              <div className="text-[12px] font-bold text-[#475569]">이전 (기존 보험)</div>
              <div className="mt-0.5 text-[20px] font-extrabold text-[#334155]">{fmtWon(cmp.beforePremium)}</div>
              <div className="truncate text-[11px] text-[#64748b]">{cmp.beforeInsurers.join(', ') || '보험사 미상'}</div>
            </div>
          ) : null}
          {cmp.plans.map((p, i) => {
            const diff = p.premium - cmp.beforePremium
            const lowest = minPremium > 0 && p.premium === minPremium
            return (
              <div key={p.id} className={['rounded-xl border bg-white p-3', lowest ? 'border-[#059669] ring-1 ring-[#059669]' : 'border-[#e2e8f0]'].join(' ')}>
                <div className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: planColor(i) }} />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-extrabold text-[#0e1e3a]">{p.label}</span>
                  {lowest ? <span className="shrink-0 rounded-full bg-[#d1fae5] px-2 py-0.5 text-[11px] font-extrabold text-[#065f46]">최저</span> : null}
                </div>
                <div className="mt-0.5 text-[20px] font-extrabold" style={{ color: planColor(i) }}>{p.premium > 0 ? fmtWon(p.premium) : '보험료 미확인'}</div>
                {cmp.hasBefore && cmp.beforePremium > 0 && p.premium > 0 ? (
                  <div className={['text-[12px] font-bold', diff <= 0 ? 'text-[#065f46]' : 'text-[#92400e]'].join(' ')}>
                    기존 대비 월 {fmtWon(Math.abs(diff))} {diff <= 0 ? '절감' : '증가'}
                  </div>
                ) : null}
                <div className="truncate text-[11px] text-[#64748b]">{p.product || '상품명 미상'}</div>
              </div>
            )
          })}
          {(() => {
            const total = cmp.plans.reduce((sum, p) => sum + p.premium, 0)
            if (total <= 0) return null
            const diff = total - cmp.beforePremium
            return (
              <div className="rounded-xl border border-[#fcd34d] bg-[#fef3c7] p-3">
                <div className="text-[12px] font-extrabold text-[#92400e]">선택 {cmp.plans.length}개사 함께 가입 시</div>
                <div className="mt-0.5 text-[20px] font-extrabold text-[#92400e]">{fmtWon(total)}</div>
                {cmp.hasBefore && cmp.beforePremium > 0 ? (
                  <div className="text-[12px] font-bold text-[#92400e]">기존 대비 월 {fmtWon(Math.abs(diff))} {diff <= 0 ? '절감' : '증가'}</div>
                ) : null}
                <div className="text-[11px] text-[#92400e]">체크한 회사 보험료 합계</div>
              </div>
            )
          })()}
        </div>
      </Card>

      {verdictCard}
      </>
      ) : null}

      {tab === 'kinds' ? kindsView : null}

      {tab === 'detail' ? overviewCard : null}
    </>
  )

  return (
    <div className="space-y-4">
      {/* 헤더 */}
      <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4 text-[#0e1e3a]">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#e8f3ff]">
                <ArrowRightLeft className="h-5 w-5 text-[#2272eb]" />
              </span>
              <h1 className="text-[19px] font-extrabold text-[#0e1e3a]">보장분석표 — 이전→이후</h1>
              <span className="rounded-full bg-[#e8f3ff] px-2.5 py-1 text-[11.5px] font-bold text-[#1b64da]">기존 보험 → 바꾼 뒤</span>
              {customerName.trim() ? <span className="rounded-full bg-[#f1f5f9] px-2.5 py-1 text-[11.5px] font-bold text-[#334155]">{customerName.trim()} 고객님</span> : null}
              <HubCustomerChip />
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-[#64748b]">
              {onFiles ? '기존 보험 증권과 새로 가입할 제안서를 올리면 AI가 담보를 읽어 한 장의 표로 비교합니다.' : TAB_INFO[tab].hint}
            </p>
          </div>
          {hasResult ? null : resetButton}
        </div>
      </div>
      {fromDraft && !hasResult ? <DraftNotice onReset={resetAll} onClose={() => setFromDraft(false)} /> : null}
      {silsonModal ? <SilsonTermsModal entries={silsonModal.entries} initial={silsonModal.initial} onClose={() => setSilsonModal(null)} /> : null}
      {hasResult ? tabBar : null}
      {onFiles ? (
      <>
      <Card>
        <div className="space-y-3 p-1">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative w-full sm:max-w-xs">
              <div className="flex items-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 focus-within:border-[#2272eb]">
                <UserRound className="h-4 w-4 shrink-0 text-[#94a3b8]" />
                <input
                  value={custQuery}
                  onChange={(e) => {
                    setCustQuery(e.target.value)
                    setCustomerName(e.target.value)
                    setCustomerId(undefined)
                    setCustOpen(true)
                  }}
                  onFocus={() => setCustOpen(true)}
                  onBlur={() => window.setTimeout(() => setCustOpen(false), 150)}
                  placeholder="고객 검색·이름 입력"
                  className="min-w-0 flex-1 bg-transparent text-[14px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8]"
                />
                {customerId ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" /> : null}
              </div>
              {custOpen && custMatches.length > 0 ? (
                <div className="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded-xl border border-[#e2e8f0] bg-white py-1 shadow-lg">
                  {custMatches.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault()
                        pickCustomer(c)
                      }}
                      className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-[#e8f3ff]"
                    >
                      <span className="truncate text-[13px] font-semibold text-[#0e1e3a]">{c.name || '이름 미상'}</span>
                      {c.phone ? <span className="shrink-0 text-[11px] text-[#64748b]">{c.phone}</span> : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <span className="text-[12px] font-semibold text-[#64748b]">
              기존 보험 = <b className="text-[#475569]">이전</b> · 새로 가입시킬 제안서 = <b className="text-[#1b64da]">이후</b> 로 지정하세요. 이후를 여러 회사 올리면 <b className="text-[#1b64da]">회사별로 따로</b> 비교합니다.
            </span>
          </div>

          {customerId ? (
            <KbCoverageFetch
              staffId={draftSession.id}
              customerId={customerId}
              onOpen={openFetched}
              // 다른 자료를 보고 있으면 화면을 바꾸지 않고 [보장분석표 열기]로 둔다
              onArrived={(id) => {
                if (items.length === 0) void openFetched(id)
              }}
            />
          ) : null}

          <ProposalWorkspaceLoader onLoad={loadWorkspaceFiles} />

          <FileDropZone onFiles={addFiles} accept="application/pdf,image/*" multiple dropLabel="여기에 제안서·증권 PDF를 놓으세요">
            <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-[#cbd5e1] bg-[#f8fafc] py-7 text-center hover:border-[#2272eb] hover:bg-[#e8f3ff]">
              <UploadCloud className="h-6 w-6 text-[#2272eb]" />
              <span className="text-[13px] font-bold text-[#0e1e3a]">제안서·증권 PDF를 올리거나 여기로 끌어다 놓으세요</span>
              <span className="text-[11px] font-semibold text-[#64748b]">PDF·사진(JPG·PNG), 여러 개 가능 · 기존 보험은 KB 보장분석표 하나만 올리면 증권별로 나눠 보여 줍니다</span>
              <input
                type="file"
                accept="application/pdf,image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  addFiles(Array.from(e.target.files ?? []))
                  e.target.value = ''
                }}
              />
            </label>
          </FileDropZone>

          {note ? (
            <div className="flex items-start gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] font-semibold text-[#92400e]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {note}
            </div>
          ) : null}

          {items.length > 0 ? (
            <div className="space-y-1.5">
              {items.map((it) => (
                <div key={it.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-[#e2e8f0] bg-white p-2">
                  <FileText className="h-4 w-4 shrink-0 text-[#64748b]" />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[#0e1e3a]">{it.file.name}</span>
                  {/* 이전/이후 토글 */}
                  <div className="inline-flex shrink-0 overflow-hidden rounded-lg border border-[#cbd5e1]">
                    {(['before', 'after'] as Kind[]).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setKind(it.id, k)}
                        disabled={analyzing}
                        className={[
                          'px-2.5 py-1 text-[12px] font-bold transition',
                          it.kind === k ? (k === 'before' ? 'bg-[#475569] text-white' : 'bg-[#2272eb] text-white') : 'bg-white text-[#64748b] hover:bg-[#f1f5f9]'
                        ].join(' ')}
                      >
                        {k === 'before' ? '이전(기존)' : '이후(신규)'}
                      </button>
                    ))}
                  </div>
                  {/* 상태 */}
                  <span className="shrink-0 text-[12px] font-semibold">
                    {it.status === 'running' ? (
                      <span className="inline-flex items-center gap-1 text-[#1b64da]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" /> {it.progress ? `긴 문서 나눠 읽는 중 ${it.progress}` : '판독 중…'}
                      </span>
                    ) : it.status === 'done' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" /> {it.fromFile ? '증권별 · ' : ''}{it.doc?.insurer ?? '완료'} · 담보 {it.doc?.items.length ?? 0}개{it.doc?.paidUp ? ' · 납입완료' : it.doc?.monthlyPremium ? ` · ${fmtWon(it.doc.monthlyPremium)}` : ''}
                      </span>
                    ) : it.status === 'error' ? (
                      <span className="text-rose-600">{it.error ?? '실패'}</span>
                    ) : (
                      <span className="text-[#94a3b8]">대기</span>
                    )}
                  </span>
                  <button type="button" onClick={() => removeItem(it.id)} aria-label={it.status === 'running' ? '판독 취소하고 빼기' : '제거'} title={it.status === 'running' ? '판독 취소하고 빼기' : '빼기'} className="shrink-0 rounded-lg p-1 text-[#64748b] hover:text-rose-600">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void analyze()}
              disabled={analyzing || pendingCount === 0}
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-[#2272eb] px-6 py-3 text-[15px] font-extrabold text-white shadow-[0_2px_10px_rgba(34,114,235,0.22)] hover:brightness-110 disabled:bg-[#f1f5f9] disabled:text-[#94a3b8] disabled:shadow-none"
            >
              {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {analyzing ? '판독 중…' : `AI 보장분석 (${pendingCount}건)`}
            </button>
            {analyzing ? (
              <button type="button" onClick={cancelAnalyze} className="inline-flex items-center gap-1.5 rounded-xl border-2 border-[#be123c] bg-white px-4 py-2 text-[14px] font-extrabold text-[#be123c] hover:bg-[#fff1f2]">
                <X className="h-4 w-4" /> 판독 취소
              </button>
            ) : null}
            {hasResult ? (
              <>
                <button
                  type="button"
                  onClick={() => void doSave()}
                  disabled={saveBusy}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-[14px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
                >
                  {saveBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} {currentId ? '저장 업데이트' : '고객에 저장'}
                </button>
                <button
                  type="button"
                  onClick={() => (multi ? exportComparisonXlsx(cmp, customerName) : exportBeforeAfterXlsx(ba, customerName))}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-4 py-2.5 text-[14px] font-bold text-[#334155] hover:bg-[#f1f5f9]"
                >
                  <Download className="h-4 w-4" /> 엑셀 내려받기
                </button>
              </>
            ) : null}
          </div>
          {saveMsg ? (
            <div className="flex items-start gap-1.5 rounded-xl border border-[#b3d4ff] bg-[#e8f3ff] px-3 py-2 text-[12px] font-semibold text-[#1b64da]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> {saveMsg}
            </div>
          ) : null}
          <p className="text-[11px] font-medium text-[#94a3b8]">AI 판독은 건당 30초~1분, 한 건씩 순서대로 처리됩니다. 금액·담보 분류가 틀리면 엑셀에서 바로 고쳐 쓰세요.</p>
        </div>
      </Card>

      {saved.length > 0 ? (
        <Card title={`저장된 분석 (${saved.length})`} icon={<FolderOpen className="h-4 w-4 text-[#2272eb]" />}>
          <div className="space-y-1.5 p-1">
            {saved.map((s) => (
              <div
                key={s.id}
                className={[
                  'flex flex-wrap items-center gap-2 rounded-xl border p-2',
                  currentId === s.id ? 'border-[#2272eb] bg-[#e8f3ff]' : 'border-[#e2e8f0] bg-white'
                ].join(' ')}
              >
                <UserRound className="h-4 w-4 shrink-0 text-[#64748b]" />
                <span className="min-w-0 flex-1 truncate text-[13px] font-extrabold text-[#0e1e3a]">{s.customerName || '이름 미상'}</span>
                <span className="shrink-0 text-[11px] font-semibold text-[#64748b]">증권 {s.docs.length}건{s.verdict ? ' · AI 총평' : ''} · {new Date(s.updatedAt).toLocaleDateString('ko-KR')}</span>
                <button
                  type="button"
                  onClick={() => loadSaved(s)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1 text-[12px] font-bold text-[#1b64da] hover:bg-[#e8f3ff]"
                >
                  <FolderOpen className="h-3.5 w-3.5" /> 다시 열기
                </button>
                <button
                  type="button"
                  onClick={() => void removeSaved(s.id)}
                  aria-label="삭제"
                  className="shrink-0 rounded-lg p-1 text-[#94a3b8] hover:text-rose-600"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {beforeDocs.length >= 2 ? (
        <Card title="현재(기존) 보험 선택" icon={<CheckCircle2 className="h-4 w-4 text-[#475569]" />}>
          <div className="space-y-1.5 p-1 text-[#0e1e3a]">
            <div className="flex flex-wrap gap-1.5">
              {beforeDocs.map((d, i) => {
                const on = !excluded.includes(d.id)
                const name = [d.insurer?.trim(), (d.product ?? '').replace(/무배당|\(무\)/g, '').trim().slice(0, 14)].filter(Boolean).join(' · ') || d.fileName.replace(/\.[^.]+$/, '') || `기존 ${i + 1}`
                return (
                  <label
                    key={d.id}
                    className={['inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[13px] font-bold', on ? 'border-[#475569] bg-[#f1f5f9] text-[#0e1e3a]' : 'border-[#cbd5e1] bg-white text-[#94a3b8] line-through'].join(' ')}
                  >
                    <input type="checkbox" checked={on} onChange={() => togglePlan(d.id)} className="h-4 w-4 accent-[#475569]" />
                    {name}
                    {d.paidUp ? <span className="text-[11px] font-bold text-[#475569] no-underline">납입완료</span> : (d.monthlyPremium ?? 0) > 0 ? <span className="text-[11px] font-semibold text-[#64748b] no-underline">{fmtWon(d.monthlyPremium ?? 0)}</span> : null}
                  </label>
                )
              })}
            </div>
            <p className="text-[11px] font-medium text-[#64748b]">
              체크를 빼면 그 보험의 보장 금액과 보험료가 ‘현재’ 합계에서 빠집니다. (올린 {beforeDocs.length}개 중 {beforeDocs.filter((d) => !excluded.includes(d.id)).length}개 포함 · 현재 월 보험료{' '}
              {fmtWon(beforeDocs.filter((d) => !excluded.includes(d.id)).reduce((t, d) => t + payingPremium(d), 0))})
            </p>
          </div>
        </Card>
      ) : null}

      {allPlans.length >= 2 ? (
        <Card title="비교할 회사 선택" icon={<CheckCircle2 className="h-4 w-4 text-[#2272eb]" />}>
          <div className="space-y-1.5 p-1 text-[#0e1e3a]">
            <div className="flex flex-wrap gap-1.5">
              {allPlans.map((p) => {
                const on = !excluded.includes(p.id)
                return (
                  <label
                    key={p.id}
                    className={['inline-flex cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[13px] font-bold', on ? 'border-[#2272eb] bg-[#e8f3ff] text-[#1b64da]' : 'border-[#cbd5e1] bg-white text-[#64748b]'].join(' ')}
                  >
                    <input type="checkbox" checked={on} onChange={() => togglePlan(p.id)} className="h-4 w-4 accent-[#2272eb]" />
                    {p.label}
                    {p.premium > 0 ? <span className="text-[11px] font-semibold text-[#64748b]">{fmtWon(p.premium)}</span> : null}
                  </label>
                )
              })}
            </div>
            <p className="text-[11px] font-medium text-[#64748b]">체크한 회사만 아래 비교·합계·AI 총평에 들어갑니다. (올린 {allPlans.length}개 중 {allPlans.length - excluded.filter((id) => allPlans.some((p) => p.id === id)).length}개 선택)</p>
          </div>
        </Card>
      ) : null}

      </>
      ) : null}

      {!onFiles && multi ? multiView : null}

      {!onFiles && !multi ? (
        <>
          {tab === 'grid' ? gridCard : null}
          {tab === 'summary' ? (
          <>
          {/* 히어로 — 보험료 절감/증가 */}
          <Card title="월 보험료 이전 → 이후" icon={<ArrowRightLeft className="h-4 w-4 text-[#2272eb]" />}>
            <div className="flex flex-col items-center gap-1.5 p-2 text-center">
              <div className="flex items-center gap-3 text-[14px]">
                <span className="text-[#475569]">이전 <b className="text-[#334155]">{fmtWon(ba.beforePremium)}</b></span>
                <ArrowRightLeft className="h-4 w-4 text-[#94a3b8]" />
                <span className="text-[#1b64da]">이후 <b>{fmtWon(ba.afterPremium)}</b></span>
              </div>
              <div
                className={[
                  'inline-flex items-center gap-2 rounded-2xl px-5 py-2.5 text-[22px] font-extrabold',
                  premiumDiff <= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-[#92400e]'
                ].join(' ')}
              >
                {premiumDiff <= 0 ? <TrendingDown className="h-6 w-6" /> : <TrendingUp className="h-6 w-6" />}월 {fmtWon(Math.abs(premiumDiff))} {premiumDiff <= 0 ? '절감' : '증가'}
              </div>
              <div className="text-[11px] text-[#94a3b8]">{ba.beforeInsurers.join(', ') || '기존 미입력'} → {ba.afterInsurers.join(', ') || '—'}</div>
            </div>
          </Card>

          {cmp.plans.length > 0 ? verdictCard : null}

          {/* 보장 변화 강조 */}
          {added.length > 0 || removed.length > 0 ? (
            <Card title="보장 변화" icon={<Sparkles className="h-4 w-4 text-[#2272eb]" />}>
              <div className="grid grid-cols-1 gap-2 p-1 sm:grid-cols-2">
                <div className="rounded-xl border border-[#b3d4ff] bg-[#e8f3ff] p-2.5">
                  <div className="mb-1.5 flex items-center gap-1 text-[12px] font-bold text-[#1b64da]">
                    <PlusCircle className="h-4 w-4" /> 새로 채워진 보장 {added.length}
                  </div>
                  {added.length ? (
                    <div className="flex flex-wrap gap-1">
                      {added.map((r) => (
                        <span key={r.category} className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-[#1b64da]">{r.category}</span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-[11px] text-[#94a3b8]">없음</span>
                  )}
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-2.5">
                  <div className="mb-1.5 flex items-center gap-1 text-[12px] font-bold text-rose-700">
                    <MinusCircle className="h-4 w-4" /> 이전에만 있던 보장 {removed.length}
                  </div>
                  {removed.length ? (
                    <div className="flex flex-wrap gap-1">
                      {removed.map((r) => (
                        <span key={r.category} className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-rose-700">{r.category}</span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-[11px] text-[#94a3b8]">없음</span>
                  )}
                </div>
              </div>
            </Card>
          ) : null}

          {/* 담보 보장금액 막대 그래프 */}
          <Card title="담보 보장금액 이전 → 이후" icon={<ArrowRightLeft className="h-4 w-4 text-[#2272eb]" />}>
            <div className="space-y-2.5 p-1">
              {rowsVis.length === 0 ? <p className="text-[12px] font-semibold text-[#64748b]">진단비·입원비·수술비·골절은 금액을 더하지 않고 각 탭에서 종류별로 보여줍니다.</p> : null}
              {rowsVis.map((v) => (
                <div key={v.row.category}>
                  <div className="mb-1 flex items-center justify-between text-[12px]">
                    <span className="font-extrabold text-[#0e1e3a]">{v.row.category}</span>
                    <span className="font-semibold">
                      <span className="text-[#94a3b8]">{fmtManwon(v.beforeSum) || '없음'}</span>
                      <span className="mx-1 text-[#cbd5e1]">→</span>
                      <span className="text-[#1b64da]">{fmtManwon(v.afterSum) || '—'}</span>
                    </span>
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5">
                      <span className="w-7 shrink-0 text-[10px] font-bold text-[#94a3b8]">이전</span>
                      <div className="h-3 flex-1 rounded-full bg-[#f1f5f9]">
                        <div className="h-3 rounded-full bg-[#cbd5e1]" style={{ width: `${v.beforeSum > 0 ? Math.max(4, (v.beforeSum / maxSum) * 100) : 0}%` }} />
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="w-7 shrink-0 text-[10px] font-bold text-[#1b64da]">이후</span>
                      <div className="h-3 flex-1 rounded-full bg-[#e8f3ff]">
                        <div className="h-3 rounded-full bg-[#2272eb]" style={{ width: `${v.afterSum > 0 ? Math.max(4, (v.afterSum / maxSum) * 100) : 0}%` }} />
                      </div>
                    </div>
                  </div>
                </div>
              ))}
              <p className="text-[11px] text-[#94a3b8]">막대는 카테고리별 가입금액 합계 기준입니다(진단비처럼 합산이 의미 있는 항목 위주로 보세요). 세부 금액은 아래 상세 표에서 확인하세요.</p>
            </div>
          </Card>

          </>
          ) : null}

          {tab === 'kinds' ? kindsView : null}

          {tab === 'detail' ? overviewCard : null}
        </>
      ) : null}

      {hasResult ? (
        <CoverageNextSteps
          note="이 보장분석 결과를 그대로 다음 단계로 넘깁니다. 고객·부족 보장은 프리필로 전달됩니다."
          steps={[
            {
              label: '첫 상담 증권분석',
              icon: <Sparkles className="h-4 w-4" />,
              onClick: () => navigate({ name: 'insurance-analysis' }),
              testId: 'next-insurance-analysis'
            },
            {
              label: '담보 합산·입원금 표',
              icon: <FileSpreadsheet className="h-4 w-4" />,
              onClick: () => navigate({ name: 'hospital-coverage' }),
              testId: 'next-hospital-coverage'
            },
            {
              label: '설계 요청서 보내기',
              icon: <FileSignature className="h-4 w-4" />,
              primary: true,
              onClick: sendPlanRequest,
              testId: 'next-plan-request'
            }
          ]}
        />
      ) : null}
    </div>
  )
}

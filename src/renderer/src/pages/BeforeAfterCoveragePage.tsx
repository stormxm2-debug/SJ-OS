import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRightLeft, UploadCloud, Loader2, FileText, X, Download, Sparkles, CheckCircle2, AlertTriangle, TrendingDown, TrendingUp, PlusCircle, MinusCircle, ChevronDown, ChevronUp, Save, UserRound, FolderOpen, Trash2 } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import FileDropZone from '@renderer/components/ui/FileDropZone'
import { listCustomers } from '@renderer/services/commercial/customerService'
import type { CustomerRecord } from '@shared/commercial/models'
import { buildDailyTable, hasDailyData, HOSPITAL_TYPES, type DailyCause, type DailyCell } from '@renderer/services/commercial/hospitalDailyBenefit'
import {
  extractCoverage,
  buildBeforeAfter,
  exportBeforeAfterXlsx,
  buildComparison,
  comparePlans,
  exportComparisonXlsx,
  cellsSum,
  saveBAAnalysis,
  listBAAnalyses,
  deleteBAAnalysis,
  fmtWon,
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
  doc?: ExtractedDoc
  error?: string
}

/** 회사별 안 색(이전은 회색 고정). */
const PLAN_COLORS = ['#4f46e5', '#0891b2', '#d97706', '#be185d', '#059669', '#7c3aed', '#b45309', '#0f766e']

const rid = (): string => `d-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
export default function BeforeAfterCoveragePage(): JSX.Element {
  const [items, setItems] = useState<Item[]>([])
  const [customerName, setCustomerName] = useState('')
  const [analyzing, setAnalyzing] = useState(false)
  const [note, setNote] = useState<string | undefined>()
  const [showTable, setShowTable] = useState(false)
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
  const [dailyCause, setDailyCause] = useState<DailyCause>('질병')
  const restoredVerdict = useRef<{ key: string; verdict?: CompareVerdict } | undefined>()

  useEffect(() => {
    void (async () => {
      const r = await listCustomers()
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
  }

  // 저장된 분석 다시 열기 — AnalysisDoc[] → Item[](status:'done')로 복원
  const loadSaved = (s: SavedBAAnalysis): void => {
    const restored = s.docs.map((d) => ({
      id: d.id || rid(),
      file: new File([], `${d.insurer || '저장'}.pdf`, { type: 'application/pdf' }),
      kind: d.kind,
      status: 'done' as const,
      doc: { insurer: d.insurer, product: d.product, monthlyPremium: d.monthlyPremium, items: d.items }
    }))
    // 저장된 AI 총평도 함께 복원 (문서 구성이 바뀌면 아래 effect 가 지운다)
    restoredVerdict.current = { key: restored.map((it) => `${it.id}:${it.kind}`).join('|'), verdict: s.verdict }
    setVerdict(s.verdict)
    setVerdictMsg(undefined)
    setItems(restored)
    setCustomerId(s.customerId)
    setCustomerName(s.customerName)
    setCustQuery(s.customerName)
    setCurrentId(s.id)
    setSaveMsg(undefined)
    setNote(undefined)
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
    setItems((prev) => [...prev, ...ok.map((file) => ({ id: rid(), file, kind: 'after' as Kind, status: 'pending' as const }))])
  }
  const setKind = (id: string, kind: Kind): void => setItems((prev) => prev.map((it) => (it.id === id ? { ...it, kind } : it)))
  const removeItem = (id: string): void => setItems((prev) => prev.filter((it) => it.id !== id))
  const patch = (id: string, p: Partial<Item>): void => setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...p } : it)))

  /** AI 추출 — 동시 호출 시 과부하로 실패하므로 한 건씩 순서대로 처리. */
  const analyze = async (): Promise<void> => {
    const todo = items.filter((it) => it.status === 'pending' || it.status === 'error')
    if (todo.length === 0 || analyzing) return
    setAnalyzing(true)
    setNote(undefined)
    for (const it of todo) {
      patch(it.id, { status: 'running', error: undefined })
      const res = await extractCoverage(it.file)
      if (res.ok && res.doc) patch(it.id, { status: 'done', doc: res.doc })
      else {
        patch(it.id, { status: 'error', error: res.error })
        if (res.disabled) {
          setNote('AI 판독 기능이 아직 켜지지 않았습니다(서버 키 미설정). 대표님께 문의해 주세요.')
          break
        }
      }
    }
    setAnalyzing(false)
  }

  const analysisDocs: AnalysisDoc[] = useMemo(
    () => items.filter((it) => it.status === 'done' && it.doc).map((it) => ({ id: it.id, fileName: it.file.name, kind: it.kind, ...(it.doc as ExtractedDoc) })),
    [items]
  )
  const ba = useMemo(() => buildBeforeAfter(analysisDocs), [analysisDocs])
  const hasResult = analysisDocs.length > 0 && ba.rows.length > 0
  const premiumDiff = ba.afterPremium - ba.beforePremium

  // 회사별 비교 — 이후 파일이 2개 이상이면 합치지 않고 각각 별도 안으로 본다.
  const cmp = useMemo(() => buildComparison(analysisDocs), [analysisDocs])
  const multi = cmp.plans.length >= 2
  const minPremium = useMemo(() => {
    const ps = cmp.plans.map((p) => p.premium).filter((n) => n > 0)
    return ps.length >= 2 ? Math.min(...ps) : 0
  }, [cmp])

  // AI 총평
  const docsKey = analysisDocs.map((d) => `${d.id}:${d.kind}`).join('|')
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
    const r = await comparePlans(analysisDocs)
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

  // 막대그래프·변화강조용 파생값
  const rowsVis = useMemo(() => ba.rows.filter((r) => r.category !== '입원비').map((r) => ({ row: r, beforeSum: rowSums(r).before, afterSum: rowSums(r).after })), [ba])
  const maxSum = useMemo(() => Math.max(1, ...rowsVis.flatMap((v) => [v.beforeSum, v.afterSum])), [rowsVis])
  const added = ba.rows.filter((r) => r.before.length === 0 && r.after.length > 0)
  const removed = ba.rows.filter((r) => r.before.length > 0 && r.after.length === 0)

  const planColor = (i: number): string => PLAN_COLORS[i % PLAN_COLORS.length]

  // AI 총평 카드 (단일안·회사별 비교 공통)
  const verdictCard = (
    <Card title="AI 총평 — 어디가 싸고 어디가 좋은지" icon={<Sparkles className="h-4 w-4 text-[#4f46e5]" />}>
      <div className="space-y-2.5 p-1 text-[#0e1e3a]">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void runVerdict()}
            disabled={verdictBusy}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#4f46e5] px-4 py-2 text-[13px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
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
              <div className="rounded-xl border border-[#c7d2fe] bg-[#eef2ff] px-3 py-2.5">
                <div className="mb-0.5 text-[11px] font-extrabold text-[#4338ca]">추천</div>
                <p className="text-[13px] font-semibold leading-relaxed text-[#0e1e3a]">{verdict.recommendation}</p>
              </div>
            ) : null}
            {verdict.plans.length > 0 ? (
              <div className="grid gap-2 sm:grid-cols-2">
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

  // 비교표 한 칸 — 합계(굵게) + 막대 + 담보 목록
  const compareCell = (cells: CellItem[], color: string, rowMax: number, best: boolean, missing: boolean, noSum = false): JSX.Element => {
    if (cells.length === 0) return missing ? <span className="text-[12px] font-bold text-[#be123c]">없음 (빠짐)</span> : <span className="text-[12px] text-[#94a3b8]">—</span>
    const sum = noSum ? 0 : cellsSum(cells)
    return (
      <div className="space-y-1">
        {noSum ? <div className="text-[11px] font-bold text-[#4338ca]">↑ 위 ‘병원별 하루 보장’ 표 참고 (합산 안 함)</div> : null}
        {sum > 0 ? (
          <>
            <div className="flex items-center gap-1">
              <span className="text-[13px] font-extrabold" style={{ color }}>{fmtManwon(sum)}</span>
              {best ? <span className="rounded-full bg-[#d1fae5] px-1.5 py-0.5 text-[10px] font-extrabold text-[#065f46]">최고</span> : null}
            </div>
            <div className="h-1.5 rounded-full bg-[#f1f5f9]">
              <div className="h-1.5 rounded-full" style={{ width: `${Math.max(4, (sum / rowMax) * 100)}%`, backgroundColor: color }} />
            </div>
          </>
        ) : null}
        {cells.map((c, i) => (
          <div key={i} className="flex items-baseline justify-between gap-1.5 text-[11px]">
            <span className="min-w-0 flex-1 break-words text-[#475569]">{c.label}</span>
            <span className="shrink-0 font-bold text-[#334155]">{cellAmountLabel(c)}</span>
          </div>
        ))}
      </div>
    )
  }

  // 입원비 — 병원별 하루 보장 (한꺼번에 더하지 않고 병원·원인·병실·간병 방식으로 나눈다)
  const inpRow = cmp.rows.find((r) => r.category === '입원비')
  const dailyCols = inpRow
    ? [
        ...(cmp.hasBefore ? [{ id: 'before', label: '이전(기존)', color: '#475569', table: buildDailyTable(inpRow.before), isPlan: false }] : []),
        ...cmp.plans.map((p, i) => ({ id: p.id, label: p.label, color: planColor(i), table: buildDailyTable(inpRow.plans[i] ?? []), isPlan: true }))
      ]
    : []
  const showDaily = dailyCols.some((c) => hasDailyData(c.table))
  const man = (n: number): string => `${n.toLocaleString('ko-KR')}만원`
  const dailyLine = (label: string, n: number, plus = true): JSX.Element | null =>
    n > 0 ? (
      <div className="flex items-baseline justify-between gap-1.5 text-[11px]">
        <span className="text-[#475569]">{label}</span>
        <span className="shrink-0 font-bold text-[#334155]">{plus ? '+' : ''}{man(n)}</span>
      </div>
    ) : null
  const dailyCellView = (c: DailyCell, color: string, best: boolean): JSX.Element => {
    if (c.items.length === 0) return <span className="text-[12px] text-[#94a3b8]">—</span>
    return (
      <div className="space-y-0.5">
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[11px] font-bold text-[#64748b]">하루 최대</span>
          <span className="text-[14px] font-extrabold" style={{ color }}>{c.max > 0 ? man(c.max) : '—'}</span>
          {best ? <span className="rounded-full bg-[#d1fae5] px-1.5 py-0.5 text-[10px] font-extrabold text-[#065f46]">최고</span> : null}
        </div>
        {dailyLine('기본 입원일당', c.base, false)}
        {dailyLine('1인실 입원 시', c.room1)}
        {dailyLine('2~3인실 입원 시', c.room23)}
        {dailyLine('간병인 사용 시', c.caregiver)}
        {dailyLine('간호간병통합병동', c.integrated)}
        {dailyLine('중환자실 입원 시', c.icu)}
        {c.late > 0 ? (
          <div className="flex items-baseline justify-between gap-1.5 border-t border-dashed border-[#e2e8f0] pt-0.5 text-[11px]">
            <span className="text-[#64748b]">181일 이후</span>
            <span className="shrink-0 font-bold text-[#64748b]">{man(c.late)}</span>
          </div>
        ) : null}
      </div>
    )
  }
  const dailyGrid = { gridTemplateColumns: `92px repeat(${Math.max(1, dailyCols.length)}, minmax(190px, 1fr))` }
  const dailyCard = showDaily ? (
    <Card title="입원비 — 어떤 병원에 입원하면 하루 얼마" icon={<ArrowRightLeft className="h-4 w-4 text-[#4f46e5]" />}>
      <div className="space-y-2 p-1 text-[#0e1e3a]">
        <div className="inline-flex overflow-hidden rounded-lg border border-[#cbd5e1]">
          {(['질병', '상해'] as DailyCause[]).map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setDailyCause(c)}
              className={['px-3 py-1 text-[12px] font-bold transition', dailyCause === c ? 'bg-[#4f46e5] text-white' : 'bg-white text-[#64748b] hover:bg-[#f1f5f9]'].join(' ')}
            >
              {c}으로 입원
            </button>
          ))}
        </div>
        <div className="overflow-x-auto">
          <div className="min-w-max overflow-hidden rounded-xl border border-[#e2e8f0] bg-white">
            <div className="grid bg-[#f8fafc] text-[12px] font-bold" style={dailyGrid}>
              <div className="border-b border-r border-[#e2e8f0] px-2 py-2 text-[#64748b]">병원</div>
              {dailyCols.map((c) => (
                <div key={c.id} className="truncate border-b border-r border-[#e2e8f0] px-2 py-2 last:border-r-0" style={{ color: c.color }}>
                  {c.label}
                </div>
              ))}
            </div>
            {HOSPITAL_TYPES.map((h) => {
              const planMax = dailyCols.filter((c) => c.isPlan).map((c) => c.table[dailyCause][h].max)
              const top = planMax.length ? Math.max(...planMax) : 0
              const showBest = planMax.length >= 2 && top > 0 && planMax.some((n) => n !== top)
              return (
                <div key={h} className="grid border-b border-[#e2e8f0] last:border-b-0" style={dailyGrid}>
                  <div className="border-r border-[#e2e8f0] px-2 py-2 text-[12px] font-extrabold text-[#0e1e3a]">{h}</div>
                  {dailyCols.map((c) => {
                    const cell = c.table[dailyCause][h]
                    return (
                      <div key={c.id} className="border-r border-[#e2e8f0] px-2 py-2 last:border-r-0">
                        {dailyCellView(cell, c.color, c.isPlan && showBest && cell.max === top)}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>
        <p className="text-[11px] leading-relaxed text-[#94a3b8]">
          ‘하루 최대’ = 기본 입원일당 + 병실(1인실·2~3인실 중 큰 쪽) + 간병(간병인·간호간병통합 중 큰 쪽). 담보명으로 병원을 나눈 계산이며, 상급종합병원은 종합병원 담보도 함께 받는 것으로 봤습니다. 지급 한도일수(30일·180일 등)와 실제 지급 조건은 약관으로 확인하세요.
        </p>
      </div>
    </Card>
  ) : null

  const gridCols = { gridTemplateColumns: `84px repeat(${cmp.plans.length + (cmp.hasBefore ? 1 : 0)}, minmax(170px, 1fr))` }

  const multiView = (
    <>
      {/* 월 보험료 — 회사별 */}
      <Card title={`월 보험료 비교 (${cmp.plans.length}개 회사안)`} icon={<ArrowRightLeft className="h-4 w-4 text-[#4f46e5]" />}>
        <div className="grid gap-2 p-1 text-[#0e1e3a] sm:grid-cols-2 lg:grid-cols-3">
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
        </div>
      </Card>

      {verdictCard}

      {dailyCard}

      {/* 담보 비교표 — 이전 | 회사별 */}
      <Card title="담보 비교표 (회사별)" icon={<ArrowRightLeft className="h-4 w-4 text-[#4f46e5]" />}>
        <div className="overflow-x-auto p-1">
          <div className="min-w-max overflow-hidden rounded-xl border border-[#e2e8f0] bg-white text-[#0e1e3a]">
            <div className="grid bg-[#f8fafc] text-[12px] font-bold" style={gridCols}>
              <div className="border-b border-r border-[#e2e8f0] px-2 py-2 text-[#64748b]">카테고리</div>
              {cmp.hasBefore ? <div className="border-b border-r border-[#e2e8f0] px-2 py-2 text-[#475569]">이전(기존)</div> : null}
              {cmp.plans.map((p, i) => (
                <div key={p.id} className="truncate border-b border-r border-[#e2e8f0] px-2 py-2 last:border-r-0" style={{ color: planColor(i) }}>
                  {p.label}
                </div>
              ))}
            </div>
            {cmp.rows.map((row) => {
              const sums = row.plans.map(cellsSum)
              const rowMax = Math.max(1, cellsSum(row.before), ...sums)
              const top = Math.max(...sums)
              // 안끼리 금액이 실제로 갈릴 때만 '최고' 표시
              const noSum = row.category === '입원비'
              const showBest = !noSum && top > 0 && sums.some((s) => s !== top)
              return (
                <div key={row.category} className="grid border-b border-[#e2e8f0] last:border-b-0" style={gridCols}>
                  <div className="border-r border-[#e2e8f0] px-2 py-2 text-[12px] font-extrabold text-[#0e1e3a]">{row.category}</div>
                  {cmp.hasBefore ? <div className="border-r border-[#e2e8f0] px-2 py-2">{compareCell(row.before, '#475569', rowMax, false, false, noSum)}</div> : null}
                  {row.plans.map((cells, i) => (
                    <div key={cmp.plans[i].id} className="border-r border-[#e2e8f0] px-2 py-2 last:border-r-0">
                      {compareCell(cells, planColor(i), rowMax, showBest && sums[i] === top, row.before.length > 0, noSum)}
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        </div>
        <p className="px-1 pt-1 text-[11px] text-[#94a3b8]">굵은 금액은 카테고리 합계, ‘최고’는 회사안끼리 비교해 합계가 가장 큰 칸입니다. ‘없음 (빠짐)’은 기존 보험에는 있는데 그 회사안에는 없는 보장입니다.</p>
      </Card>
    </>
  )

  return (
    <div className="space-y-4">
      <Card title="보장분석 이전이후" icon={<ArrowRightLeft className="h-4 w-4 text-[#4f46e5]" />}>
        <div className="space-y-3 p-1">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative w-full sm:max-w-xs">
              <div className="flex items-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 focus-within:border-[#4f46e5]">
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
                      className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left hover:bg-[#eef2ff]"
                    >
                      <span className="truncate text-[13px] font-semibold text-[#0e1e3a]">{c.name || '이름 미상'}</span>
                      {c.phone ? <span className="shrink-0 text-[11px] text-[#64748b]">{c.phone}</span> : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <span className="text-[12px] font-semibold text-[#64748b]">
              기존 보험 = <b className="text-[#475569]">이전</b> · 새로 가입시킬 제안서 = <b className="text-[#4338ca]">이후</b> 로 지정하세요. 이후를 여러 회사 올리면 <b className="text-[#4338ca]">회사별로 따로</b> 비교합니다.
            </span>
          </div>

          <FileDropZone onFiles={addFiles} accept="application/pdf,image/*" multiple dropLabel="여기에 제안서·증권 PDF를 놓으세요">
            <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-[#cbd5e1] bg-[#f8fafc] py-7 text-center hover:border-[#4f46e5] hover:bg-[#eef2ff]">
              <UploadCloud className="h-6 w-6 text-[#4f46e5]" />
              <span className="text-[13px] font-bold text-[#0e1e3a]">제안서·증권 PDF를 올리거나 여기로 끌어다 놓으세요</span>
              <span className="text-[11px] font-semibold text-[#64748b]">PDF·사진(JPG·PNG), 여러 개 가능 · 가입제안서의 담보·가입금액을 자동으로 읽습니다</span>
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
                          it.kind === k ? (k === 'before' ? 'bg-[#475569] text-white' : 'bg-[#4f46e5] text-white') : 'bg-white text-[#64748b] hover:bg-[#f1f5f9]'
                        ].join(' ')}
                      >
                        {k === 'before' ? '이전(기존)' : '이후(신규)'}
                      </button>
                    ))}
                  </div>
                  {/* 상태 */}
                  <span className="shrink-0 text-[12px] font-semibold">
                    {it.status === 'running' ? (
                      <span className="inline-flex items-center gap-1 text-[#4338ca]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" /> 판독 중…
                      </span>
                    ) : it.status === 'done' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700">
                        <CheckCircle2 className="h-3.5 w-3.5" /> {it.doc?.insurer ?? '완료'} · 담보 {it.doc?.items.length ?? 0}개{it.doc?.monthlyPremium ? ` · ${fmtWon(it.doc.monthlyPremium)}` : ''}
                      </span>
                    ) : it.status === 'error' ? (
                      <span className="text-rose-600">{it.error ?? '실패'}</span>
                    ) : (
                      <span className="text-[#94a3b8]">대기</span>
                    )}
                  </span>
                  <button type="button" onClick={() => removeItem(it.id)} disabled={analyzing} aria-label="제거" className="shrink-0 rounded-lg p-1 text-[#94a3b8] hover:text-rose-600 disabled:opacity-40">
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void analyze()}
              disabled={analyzing || pendingCount === 0}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#4f46e5] px-4 py-2.5 text-[14px] font-extrabold text-white hover:brightness-110 disabled:opacity-50"
            >
              {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {analyzing ? '판독 중…' : `AI 보장분석 (${pendingCount}건)`}
            </button>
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
            <div className="flex items-start gap-1.5 rounded-xl border border-[#c7d2fe] bg-[#eef2ff] px-3 py-2 text-[12px] font-semibold text-[#4338ca]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> {saveMsg}
            </div>
          ) : null}
          <p className="text-[11px] font-medium text-[#94a3b8]">AI 판독은 건당 30초~1분, 한 건씩 순서대로 처리됩니다. 금액·담보 분류가 틀리면 엑셀에서 바로 고쳐 쓰세요.</p>
        </div>
      </Card>

      {saved.length > 0 ? (
        <Card title={`저장된 분석 (${saved.length})`} icon={<FolderOpen className="h-4 w-4 text-[#4f46e5]" />}>
          <div className="space-y-1.5 p-1">
            {saved.map((s) => (
              <div
                key={s.id}
                className={[
                  'flex flex-wrap items-center gap-2 rounded-xl border p-2',
                  currentId === s.id ? 'border-[#4f46e5] bg-[#eef2ff]' : 'border-[#e2e8f0] bg-white'
                ].join(' ')}
              >
                <UserRound className="h-4 w-4 shrink-0 text-[#64748b]" />
                <span className="min-w-0 flex-1 truncate text-[13px] font-extrabold text-[#0e1e3a]">{s.customerName || '이름 미상'}</span>
                <span className="shrink-0 text-[11px] font-semibold text-[#64748b]">증권 {s.docs.length}건{s.verdict ? ' · AI 총평' : ''} · {new Date(s.updatedAt).toLocaleDateString('ko-KR')}</span>
                <button
                  type="button"
                  onClick={() => loadSaved(s)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1 text-[12px] font-bold text-[#4338ca] hover:bg-[#eef2ff]"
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

      {hasResult && multi ? multiView : null}

      {hasResult && !multi ? (
        <>
          {/* 히어로 — 보험료 절감/증가 */}
          <Card title="월 보험료 이전 → 이후" icon={<ArrowRightLeft className="h-4 w-4 text-[#4f46e5]" />}>
            <div className="flex flex-col items-center gap-1.5 p-2 text-center">
              <div className="flex items-center gap-3 text-[14px]">
                <span className="text-[#475569]">이전 <b className="text-[#334155]">{fmtWon(ba.beforePremium)}</b></span>
                <ArrowRightLeft className="h-4 w-4 text-[#94a3b8]" />
                <span className="text-[#4338ca]">이후 <b>{fmtWon(ba.afterPremium)}</b></span>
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

          {dailyCard}

          {/* 보장 변화 강조 */}
          {added.length > 0 || removed.length > 0 ? (
            <Card title="보장 변화" icon={<Sparkles className="h-4 w-4 text-[#4f46e5]" />}>
              <div className="grid gap-2 p-1 sm:grid-cols-2">
                <div className="rounded-xl border border-[#c7d2fe] bg-[#eef2ff] p-2.5">
                  <div className="mb-1.5 flex items-center gap-1 text-[12px] font-bold text-[#4338ca]">
                    <PlusCircle className="h-4 w-4" /> 새로 채워진 보장 {added.length}
                  </div>
                  {added.length ? (
                    <div className="flex flex-wrap gap-1">
                      {added.map((r) => (
                        <span key={r.category} className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-[#4338ca]">{r.category}</span>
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
          <Card title="담보 보장금액 이전 → 이후" icon={<ArrowRightLeft className="h-4 w-4 text-[#4f46e5]" />}>
            <div className="space-y-2.5 p-1">
              {rowsVis.map((v) => (
                <div key={v.row.category}>
                  <div className="mb-1 flex items-center justify-between text-[12px]">
                    <span className="font-extrabold text-[#0e1e3a]">{v.row.category}</span>
                    <span className="font-semibold">
                      <span className="text-[#94a3b8]">{fmtManwon(v.beforeSum) || '없음'}</span>
                      <span className="mx-1 text-[#cbd5e1]">→</span>
                      <span className="text-[#4338ca]">{fmtManwon(v.afterSum) || '—'}</span>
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
                      <span className="w-7 shrink-0 text-[10px] font-bold text-[#4338ca]">이후</span>
                      <div className="h-3 flex-1 rounded-full bg-[#eef2ff]">
                        <div className="h-3 rounded-full bg-[#4f46e5]" style={{ width: `${v.afterSum > 0 ? Math.max(4, (v.afterSum / maxSum) * 100) : 0}%` }} />
                      </div>
                    </div>
                  </div>
                </div>
              ))}
              <p className="text-[11px] text-[#94a3b8]">막대는 카테고리별 가입금액 합계 기준입니다(진단비처럼 합산이 의미 있는 항목 위주로 보세요). 세부 금액은 아래 상세 표에서 확인하세요.</p>
            </div>
          </Card>

          {/* 담보 상세 (접기/펼치기) */}
          <Card title="담보 상세 (이전 / 이후)" icon={<ArrowRightLeft className="h-4 w-4 text-[#4f46e5]" />}>
            <button
              type="button"
              onClick={() => setShowTable((s) => !s)}
              className="mb-2 inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-2.5 py-1 text-[12px] font-bold text-[#4338ca] hover:bg-[#eef2ff]"
            >
              {showTable ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />} 상세 표 {showTable ? '접기' : '펼치기'}
            </button>
            {showTable ? (
              <div className="overflow-hidden rounded-xl border border-[#e2e8f0]">
                <div className="grid grid-cols-[88px_1fr_1fr] bg-[#f8fafc] text-[11px] font-bold text-[#64748b]">
                  <div className="border-b border-r border-[#e2e8f0] px-2 py-2">카테고리</div>
                  <div className="border-b border-r border-[#e2e8f0] px-2 py-2">이전(기존)</div>
                  <div className="border-b border-[#e2e8f0] px-2 py-2 text-[#4338ca]">이후(신규)</div>
                </div>
                {ba.rows.map((row) => (
                  <div key={row.category} className="grid grid-cols-[88px_1fr_1fr] border-b border-[#e2e8f0] last:border-b-0">
                    <div className="border-r border-[#e2e8f0] px-2 py-2 text-[12px] font-extrabold text-[#0e1e3a]">{row.category}</div>
                    <div className="space-y-1 border-r border-[#e2e8f0] px-2 py-2">
                      {row.before.length === 0 ? (
                        <span className="text-[12px] text-[#c026d3]">없음</span>
                      ) : (
                        row.before.map((c, i) => (
                          <div key={i} className="flex items-baseline justify-between gap-2 text-[12px]">
                            <span className="min-w-0 flex-1 break-words text-[#334155]">{c.label}</span>
                            <span className="shrink-0 font-bold text-[#0e1e3a]">{cellAmountLabel(c)}</span>
                          </div>
                        ))
                      )}
                    </div>
                    <div className="space-y-1 px-2 py-2">
                      {row.after.length === 0 ? (
                        <span className="text-[12px] text-[#94a3b8]">—</span>
                      ) : (
                        row.after.map((c, i) => (
                          <div key={i} className="flex items-baseline justify-between gap-2 text-[12px]">
                            <span className="min-w-0 flex-1 break-words text-[#334155]">
                              {c.label}
                              {c.insurer ? <span className="ml-1 rounded bg-[#eef2ff] px-1 text-[10px] font-semibold text-[#4338ca]">{c.insurer}</span> : null}
                            </span>
                            <span className="shrink-0 font-extrabold text-[#4338ca]">{cellAmountLabel(c)}</span>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </Card>
        </>
      ) : null}
    </div>
  )
}

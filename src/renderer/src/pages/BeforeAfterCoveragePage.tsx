import { useEffect, useMemo, useState } from 'react'
import { ArrowRightLeft, UploadCloud, Loader2, FileText, X, Download, Sparkles, CheckCircle2, AlertTriangle, TrendingDown, TrendingUp, PlusCircle, MinusCircle, ChevronDown, ChevronUp, Save, UserRound, FolderOpen, Trash2 } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import FileDropZone from '@renderer/components/ui/FileDropZone'
import { listCustomers } from '@renderer/services/commercial/customerService'
import type { CustomerRecord } from '@shared/commercial/models'
import {
  extractCoverage,
  buildBeforeAfter,
  exportBeforeAfterXlsx,
  saveBAAnalysis,
  listBAAnalyses,
  deleteBAAnalysis,
  fmtWon,
  fmtManwon,
  cellAmountLabel,
  rowSums,
  type AnalysisDoc,
  type SavedBAAnalysis,
  type ExtractedDoc
} from '@renderer/services/commercial/beforeAfterCoverageService'

/**
 * 보장분석 이전이후 — 기존/신규 가입제안서·증권 PDF를 올리면 AI가 담보·가입금액을 뽑아
 * 이전(기존) → 이후(신규)를 카테고리별로 한눈에 비교해 준다. 엑셀로도 내려받는다.
 * 서버 저장 없음(화면 작업용). 흰 카드 + 진한 글자(대비 규칙) 준수.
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
    setItems(
      s.docs.map((d) => ({
        id: d.id || rid(),
        file: new File([], `${d.insurer || '저장'}.pdf`, { type: 'application/pdf' }),
        kind: d.kind,
        status: 'done' as const,
        doc: { insurer: d.insurer, product: d.product, monthlyPremium: d.monthlyPremium, items: d.items }
      }))
    )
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

  const doSave = async (): Promise<void> => {
    if (analysisDocs.length === 0 || saveBusy) return
    const name = customerName.trim()
    if (!name) {
      setSaveMsg('고객 이름을 입력하거나 고객을 선택해 주세요.')
      return
    }
    setSaveBusy(true)
    setSaveMsg(undefined)
    const r = await saveBAAnalysis({ id: currentId, customerId, customerName: name, docs: analysisDocs })
    if (r.ok) {
      setCurrentId(r.id)
      setSaveMsg('고객에 저장했습니다.')
      const s = await listBAAnalyses()
      if (s.ok) setSaved(s.items)
    } else {
      setSaveMsg(r.error || '저장에 실패했습니다. 로그인 상태를 확인해 주세요.')
    }
    setSaveBusy(false)
  }

  const pendingCount = items.filter((it) => it.status === 'pending' || it.status === 'error').length

  // 막대그래프·변화강조용 파생값
  const rowsVis = useMemo(() => ba.rows.map((r) => ({ row: r, beforeSum: rowSums(r).before, afterSum: rowSums(r).after })), [ba])
  const maxSum = useMemo(() => Math.max(1, ...rowsVis.flatMap((v) => [v.beforeSum, v.afterSum])), [rowsVis])
  const added = ba.rows.filter((r) => r.before.length === 0 && r.after.length > 0)
  const removed = ba.rows.filter((r) => r.before.length > 0 && r.after.length === 0)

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
              기존 보험 = <b className="text-[#475569]">이전</b> · 새로 가입시킬 제안서 = <b className="text-[#4338ca]">이후</b> 로 지정하세요.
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
                  onClick={() => exportBeforeAfterXlsx(ba, customerName)}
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
                <span className="shrink-0 text-[11px] font-semibold text-[#64748b]">증권 {s.docs.length}건 · {new Date(s.updatedAt).toLocaleDateString('ko-KR')}</span>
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

      {hasResult ? (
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

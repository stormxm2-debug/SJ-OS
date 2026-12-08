import { useMemo, useState } from 'react'
import { ArrowRightLeft, UploadCloud, Loader2, FileText, X, Download, Sparkles, CheckCircle2, AlertTriangle } from 'lucide-react'
import Card from '@renderer/components/ui/Card'
import FileDropZone from '@renderer/components/ui/FileDropZone'
import {
  extractCoverage,
  buildBeforeAfter,
  exportBeforeAfterXlsx,
  type AnalysisDoc,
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
const won = (n: number): string => `${n.toLocaleString('ko-KR')}원`

export default function BeforeAfterCoveragePage(): JSX.Element {
  const [items, setItems] = useState<Item[]>([])
  const [customerName, setCustomerName] = useState('')
  const [analyzing, setAnalyzing] = useState(false)
  const [note, setNote] = useState<string | undefined>()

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

  const pendingCount = items.filter((it) => it.status === 'pending' || it.status === 'error').length

  return (
    <div className="space-y-4">
      <Card title="보장분석 이전이후" icon={<ArrowRightLeft className="h-4 w-4 text-[#4f46e5]" />}>
        <div className="space-y-3 p-1">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="고객 이름 (엑셀 파일명·제목에 들어감)"
              className="w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2 text-[14px] text-[#0e1e3a] outline-none placeholder:text-[#94a3b8] focus:border-[#4f46e5] sm:max-w-xs"
            />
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
                        <CheckCircle2 className="h-3.5 w-3.5" /> {it.doc?.insurer ?? '완료'} · 담보 {it.doc?.items.length ?? 0}개{it.doc?.monthlyPremium ? ` · ${won(it.doc.monthlyPremium)}` : ''}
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
              <button
                type="button"
                onClick={() => exportBeforeAfterXlsx(ba, customerName)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-4 py-2.5 text-[14px] font-bold text-[#334155] hover:bg-[#f1f5f9]"
              >
                <Download className="h-4 w-4" /> 엑셀 내려받기
              </button>
            ) : null}
          </div>
          <p className="text-[11px] font-medium text-[#94a3b8]">AI 판독은 건당 30초~1분, 한 건씩 순서대로 처리됩니다. 금액·담보 분류가 틀리면 엑셀에서 바로 고쳐 쓰세요.</p>
        </div>
      </Card>

      {hasResult ? (
        <>
          {/* 보험료 요약 */}
          <Card title="월 보험료 이전 → 이후" icon={<ArrowRightLeft className="h-4 w-4 text-[#4f46e5]" />}>
            <div className="grid grid-cols-3 gap-2 p-1 text-center">
              <div className="rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3">
                <div className="text-[11px] font-bold text-[#64748b]">이전(기존) 합계</div>
                <div className="mt-0.5 text-[18px] font-extrabold text-[#475569]">{won(ba.beforePremium)}</div>
                <div className="text-[10px] text-[#94a3b8]">{ba.beforeInsurers.join(', ') || '—'}</div>
              </div>
              <div className="rounded-xl border border-[#c7d2fe] bg-[#eef2ff] p-3">
                <div className="text-[11px] font-bold text-[#4338ca]">이후(신규) 합계</div>
                <div className="mt-0.5 text-[18px] font-extrabold text-[#4338ca]">{won(ba.afterPremium)}</div>
                <div className="text-[10px] text-[#6366f1]">{ba.afterInsurers.join(', ') || '—'}</div>
              </div>
              <div className={['rounded-xl border p-3', premiumDiff <= 0 ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'].join(' ')}>
                <div className={['text-[11px] font-bold', premiumDiff <= 0 ? 'text-emerald-700' : 'text-[#92400e]'].join(' ')}>차액</div>
                <div className={['mt-0.5 text-[18px] font-extrabold', premiumDiff <= 0 ? 'text-emerald-700' : 'text-[#92400e]'].join(' ')}>
                  {premiumDiff > 0 ? '+' : ''}
                  {won(premiumDiff)}
                </div>
                <div className="text-[10px] text-[#94a3b8]">{premiumDiff <= 0 ? '보험료 절감' : '보험료 증가'}</div>
              </div>
            </div>
          </Card>

          {/* 담보 이전이후 비교 */}
          <Card title="담보 이전 → 이후 (카테고리별)" icon={<ArrowRightLeft className="h-4 w-4 text-[#4f46e5]" />}>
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
                          <span className="shrink-0 font-bold text-[#0e1e3a]">{c.amountText || (c.amountManwon != null ? `${c.amountManwon}만원` : '—')}</span>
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
                          <span className="shrink-0 font-extrabold text-[#4338ca]">{c.amountText || (c.amountManwon != null ? `${c.amountManwon}만원` : '—')}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </>
      ) : null}
    </div>
  )
}

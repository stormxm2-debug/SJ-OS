import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Download, FileText, Loader2, Plus, Share2, Trash2, X } from 'lucide-react'
import { extractPdfPages, parseCoverageTable } from '@renderer/services/commercial/proposalParser'
import { detectCompany } from '@renderer/services/commercial/hospitalCoverage'
import { comboLines, comboRowsOf, decideCombo, docTotals, uniqueCompanies, type ComboRow } from '@renderer/services/commercial/comboDesign'
import { contentBottom, copyImage, markedImage, markRect, renderPages, saveImage, shareImage, type PageImage } from '@renderer/services/commercial/comboRender'

/**
 * 복합 설계 (2026-12-18 대표 요청 · 시안 승인).
 *
 * 여러 보험사 가입제안서 PDF를 올리면 같은 특약은 더 싼 회사 것만 남기고,
 * 나머지 회사의 그 특약 줄에 PDF 그림 그대로 빨간 X를 쳐 준다 → 그림을 복사해 매니저에게.
 * 자동 결과는 비교표의 칸이나 PDF의 줄을 눌러 바꿀 수 있다.
 * PDF 는 기기 안에서만 읽고 그린다 (서버·AI 전송 없음). 색은 고정 hex (밝은 테마 규칙).
 */

interface ComboDoc {
  file: File
  company: string
  rawRows: ReturnType<typeof parseCoverageTable>['rows']
  warning?: string
}

const won = (n: number): string => `${Math.round(n).toLocaleString('ko-KR')}원`

function stamp(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`
}

async function readDoc(file: File): Promise<ComboDoc> {
  const { pages, scannedPages } = await extractPdfPages(await file.arrayBuffer())
  const { rows, warnings } = parseCoverageTable(pages)
  const company = detectCompany(pages, file.name) ?? ''
  let warning: string | undefined
  if (pages.length > 0 && scannedPages.length === pages.length) warning = '사진·스캔 PDF라 글자를 읽지 못했어요.'
  else if (rows.length === 0) warning = warnings[0] ?? '특약 표를 찾지 못했어요.'
  return { file, company, rawRows: rows, warning }
}

export default function ComboDesignPage(): JSX.Element {
  const [docs, setDocs] = useState<ComboDoc[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<'compare' | 'pdf'>('compare')
  const [pdfDoc, setPdfDoc] = useState(0)
  const [showSole, setShowSole] = useState(false)
  // 자동 결과에서 FC 가 손으로 바꾼 것 (행 id → 뺄지)
  const [override, setOverride] = useState<Record<string, boolean>>({})
  const [images, setImages] = useState<Record<number, PageImage[] | 'loading' | 'error'>>({})
  const [toast, setToast] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const companies = useMemo(() => uniqueCompanies(docs.map((d) => d.company)), [docs])
  const rows: ComboRow[] = useMemo(() => docs.flatMap((d, i) => comboRowsOf(i, companies[i], d.rawRows)), [docs, companies])
  const decision = useMemo(() => decideCombo(rows), [rows])
  const removed = useMemo(() => {
    const out = new Set(decision.removed)
    for (const [id, on] of Object.entries(override)) {
      if (on) out.add(id)
      else out.delete(id)
    }
    return out
  }, [decision, override])
  const lines = useMemo(() => comboLines(rows, decision.mix, docs.length), [rows, decision, docs.length])
  const totals = useMemo(() => docTotals(rows, removed, docs.length), [rows, removed, docs.length])
  const keptSum = totals.reduce((n, t) => n + t.kept, 0)
  const removedSum = totals.reduce((n, t) => n + t.removed, 0)
  const removedCount = totals.reduce((n, t) => n + t.removedCount, 0)
  const ready = docs.filter((d) => d.rawRows.length > 0).length >= 2

  const toggle = (id: string): void => setOverride((o) => ({ ...o, [id]: !removed.has(id) }))

  const say = (msg: string): void => {
    setToast(msg)
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 2600)
  }

  const addFiles = async (list: FileList | null): Promise<void> => {
    const files = Array.from(list ?? []).filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf')
    if (files.length === 0) return
    setBusy(true)
    setError(null)
    const read: ComboDoc[] = []
    for (const f of files) {
      try {
        read.push(await readDoc(f))
      } catch {
        read.push({ file: f, company: '', rawRows: [], warning: '파일을 열지 못했어요. 비밀번호가 걸린 PDF인지 확인해 주세요.' })
      }
    }
    setDocs((prev) => [...prev, ...read])
    setOverride({})
    setImages({})
    setBusy(false)
  }

  const removeDoc = (i: number): void => {
    setDocs((prev) => prev.filter((_, j) => j !== i))
    setOverride({})
    setImages({})
    setPdfDoc(0)
  }

  // X 표시 PDF 탭을 열면 그 회사의 특약 표가 있는 쪽만 그림으로 그린다
  useEffect(() => {
    if (tab !== 'pdf' || !docs[pdfDoc] || images[pdfDoc]) return
    const pageNums = [...new Set(rows.filter((r) => r.doc === pdfDoc && r.box).map((r) => r.pageNum))].sort((a, b) => a - b)
    setImages((m) => ({ ...m, [pdfDoc]: 'loading' }))
    renderPages(docs[pdfDoc].file, pageNums)
      .then((imgs) => setImages((m) => ({ ...m, [pdfDoc]: imgs })))
      .catch(() => setImages((m) => ({ ...m, [pdfDoc]: 'error' })))
  }, [tab, pdfDoc, docs, rows, images])

  const docRemovedMarks = (d: number): { pageNum: number; box: NonNullable<ComboRow['box']> }[] =>
    rows.filter((r) => r.doc === d && r.box && removed.has(r.id)).map((r) => ({ pageNum: r.pageNum, box: r.box! }))

  const makeImage = async (d: number): Promise<Blob> => {
    const imgs = images[d]
    if (!Array.isArray(imgs) || imgs.length === 0) throw new Error('그림이 아직 준비되지 않았어요.')
    const marks = docRemovedMarks(d)
    const crop = Object.fromEntries(imgs.map((p) => [p.pageNum, cropOf(d, p)]))
    const t = totals[d]
    return markedImage(imgs, marks, `${companies[d]} · 뺄 특약 ${t?.removedCount ?? 0}개 (월 ${won(t?.removed ?? 0)}) → 남는 보험료 월 ${won(t?.kept ?? 0)}`, crop)
  }
  /** 쪽마다 담보표 아래 빈 곳은 잘라 보여 준다 (화면·그림 같게) */
  const cropOf = (d: number, p: PageImage): number =>
    contentBottom(
      p,
      rows.filter((r) => r.doc === d && r.pageNum === p.pageNum && r.box).map((r) => r.box!)
    )
  const fileName = (d: number): string => `복합설계_${companies[d]}_${stamp()}.png`

  const onCopy = async (): Promise<void> => {
    const ok = await copyImage(() => makeImage(pdfDoc))
    if (ok) say('복사했어요. 카톡 대화창에 붙여넣기 하세요.')
    else {
      try {
        const blob = await makeImage(pdfDoc)
        say(saveImage(blob, fileName(pdfDoc)) ? '이 기기는 복사가 안 돼서 그림으로 저장했어요.' : '복사하지 못했어요.')
      } catch (e) {
        say(e instanceof Error ? e.message : '복사하지 못했어요.')
      }
    }
  }
  const onShare = async (): Promise<void> => {
    try {
      const r = await shareImage(await makeImage(pdfDoc), fileName(pdfDoc))
      if (r === 'saved') say('공유창이 없어 그림으로 저장했어요. 카톡에 첨부해 보내세요.')
      else if (r === 'failed') say('보내지 못했어요.')
    } catch (e) {
      say(e instanceof Error ? e.message : '보내지 못했어요.')
    }
  }
  const onSave = async (): Promise<void> => {
    try {
      say(saveImage(await makeImage(pdfDoc), fileName(pdfDoc)) ? '그림으로 저장했어요.' : '저장하지 못했어요.')
    } catch (e) {
      say(e instanceof Error ? e.message : '저장하지 못했어요.')
    }
  }

  const compared = lines.filter((l) => l.compared)
  const sole = lines.filter((l) => !l.compared)
  const pdfImgs = images[pdfDoc]

  return (
    <div className="mx-auto max-w-3xl space-y-3 pb-24 text-[#0e1e3a]">
      <div className="px-1">
        <h1 className="text-[22px] font-extrabold leading-snug text-[#0e1e3a]">복합 설계</h1>
        <p className="mt-0.5 text-[13px] text-[#64748b]">같은 특약은 더 싼 회사 것만 남기고, 뺄 특약은 PDF에 X를 쳐 드려요.</p>
      </div>

      {/* ─── 가입제안서 올리기 ─── */}
      <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-5 py-4">
        <div className="mb-2 text-[13px] font-bold text-[#64748b]">가입제안서 PDF · 회사마다 1개씩</div>
        <div className="space-y-2">
          {docs.map((d, i) => (
            <div key={`${d.file.name}-${i}`} className="flex items-center gap-3 rounded-xl bg-[#f8fafc] px-3 py-2.5">
              <FileText className="h-5 w-5 shrink-0 text-[#2272eb]" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-bold text-[#0e1e3a]">{companies[i]}</div>
                <div className="truncate text-[12px] text-[#64748b]">
                  {d.warning ? <span className="font-semibold text-[#b45309]">{d.warning}</span> : `특약 ${d.rawRows.length}개 읽음`} · {d.file.name}
                </div>
              </div>
              <button type="button" onClick={() => removeDoc(i)} aria-label="이 파일 빼기" className="shrink-0 rounded-lg p-2 text-[#94a3b8] active:text-[#be123c]">
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            void addFiles(e.target.files)
            e.target.value = ''
          }}
        />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-2xl bg-[#2272eb] py-3.5 text-[16px] font-extrabold text-white active:brightness-110 disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Plus className="h-5 w-5" />}
          {busy ? '읽는 중…' : docs.length === 0 ? '가입제안서 PDF 올리기' : '다른 회사 제안서 추가'}
        </button>
        {error ? <p className="mt-2 text-[13px] font-semibold text-[#be123c]">{error}</p> : null}
        {!ready && docs.length > 0 ? <p className="mt-2 text-[13px] text-[#64748b]">회사가 다른 제안서를 2개 이상 올리면 비교해 드려요.</p> : null}
      </div>

      {ready ? (
        <>
          {/* ─── 요약 (홈과 같은 파란 카드) ─── */}
          <div className="rounded-[22px] bg-[#2272eb] p-5 text-white">
            <div className="text-[13px] font-semibold text-white/85">더 싼 특약만 골랐어요</div>
            <div className="mt-1 text-[26px] font-extrabold leading-tight tabular-nums text-white">가입할 특약 월 {won(keptSum)}</div>
            <div className="mt-1 text-[14px] font-semibold text-white">
              뺄 특약 {removedCount}개 · 월 {won(removedSum)}
            </div>
            <div className="mt-3 space-y-1 border-t border-white/25 pt-3">
              {companies.map((c, i) => (
                <div key={c} className="flex items-baseline gap-2 text-[14px]">
                  <span className="min-w-0 truncate font-bold text-white">{c}</span>
                  <span className="ml-auto shrink-0 tabular-nums text-white/90">
                    남김 {won(totals[i]?.kept ?? 0)} · 뺌 {totals[i]?.removedCount ?? 0}개
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* ─── 탭 ─── */}
          <div className="grid grid-cols-2 gap-1 rounded-2xl bg-[#e2e8f0] p-1">
            {(
              [
                ['compare', '특약 비교'],
                ['pdf', 'X 표시한 PDF']
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={['rounded-xl py-2.5 text-[15px] font-extrabold transition', tab === k ? 'bg-white text-[#0e1e3a] shadow-sm' : 'text-[#475569]'].join(' ')}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'compare' ? (
            <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-4 py-4">
              <p className="mb-2 px-1 text-[12px] text-[#64748b]">칸을 누르면 뺄지 남길지 바꿀 수 있어요. 가입금액이 다르면 1천만원당 보험료로 비교했어요.</p>
              <div className="grid items-center gap-x-2 border-b border-[#e2e8f0] pb-2 text-[12px] font-bold text-[#64748b]" style={{ gridTemplateColumns: `minmax(0,1.3fr) repeat(${docs.length}, minmax(0,1fr))` }}>
                <span className="px-1">특약</span>
                {companies.map((c) => (
                  <span key={c} className="truncate text-right">
                    {c}
                  </span>
                ))}
              </div>
              {compared.map((l) => (
                <LineRow key={l.key} label={l.label} cells={l.byDoc} removed={removed} onToggle={toggle} cols={docs.length} />
              ))}
              {sole.length > 0 ? (
                <>
                  <button type="button" onClick={() => setShowSole((v) => !v)} className="mt-3 w-full rounded-xl bg-[#f1f5f9] py-2.5 text-[13px] font-bold text-[#475569]">
                    한 회사에만 있는 특약 {sole.length}개 (그대로 가입) {showSole ? '접기' : '보기'}
                  </button>
                  {showSole ? sole.map((l) => <LineRow key={l.key} label={l.label} cells={l.byDoc} removed={removed} onToggle={toggle} cols={docs.length} />) : null}
                </>
              ) : null}
            </div>
          ) : (
            <div className="rounded-[22px] border border-[#e2e8f0] bg-white px-4 py-4">
              <div className="mb-3 flex gap-1.5 overflow-x-auto">
                {companies.map((c, i) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setPdfDoc(i)}
                    className={['shrink-0 rounded-full px-3.5 py-2 text-[14px] font-bold', pdfDoc === i ? 'bg-[#2272eb] text-white' : 'bg-[#f1f5f9] text-[#475569]'].join(' ')}
                  >
                    {c} · 뺌 {totals[i]?.removedCount ?? 0}
                  </button>
                ))}
              </div>
              <p className="mb-2 text-[12px] text-[#64748b]">줄을 누르면 X를 넣거나 지울 수 있어요.</p>
              {pdfImgs === 'loading' || pdfImgs === undefined ? (
                <div className="flex items-center gap-2 py-10 text-[14px] font-semibold text-[#94a3b8]">
                  <Loader2 className="h-4 w-4 animate-spin" /> PDF를 그리는 중…
                </div>
              ) : pdfImgs === 'error' || pdfImgs.length === 0 ? (
                <div className="py-8 text-[14px] font-semibold text-[#b45309]">PDF를 그리지 못했어요. 파일을 다시 올려 주세요.</div>
              ) : (
                <div className="space-y-3">
                  {pdfImgs.map((p) => (
                    <div
                      key={p.pageNum}
                      className="relative overflow-hidden rounded-lg border border-[#e2e8f0] bg-white"
                      style={{ aspectRatio: `${p.width} / ${cropOf(pdfDoc, p)}` }}
                    >
                      <img src={p.url} alt={`${p.pageNum}쪽`} className="absolute left-0 top-0 block w-full select-none" draggable={false} />
                      {rows
                        .filter((r) => r.doc === pdfDoc && r.pageNum === p.pageNum && r.box)
                        .map((r) => {
                          const m = markRect(r.box!)
                          const on = removed.has(r.id)
                          return (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => toggle(r.id)}
                              title={`${r.name} ${r.premium}`}
                              aria-label={`${r.name} ${on ? 'X 지우기' : 'X 넣기'}`}
                              className={['absolute', on ? 'bg-[rgba(225,29,72,0.12)]' : 'active:bg-[rgba(34,114,235,0.12)]'].join(' ')}
                              style={{ left: `${(m.x / p.width) * 100}%`, top: `${(m.y / cropOf(pdfDoc, p)) * 100}%`, width: `${(m.w / p.width) * 100}%`, height: `${(m.h / cropOf(pdfDoc, p)) * 100}%` }}
                            >
                              {on ? (
                                <svg className="absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
                                  <line x1="0" y1="0" x2="100" y2="100" stroke="#e11d48" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
                                  <line x1="0" y1="100" x2="100" y2="0" stroke="#e11d48" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
                                </svg>
                              ) : null}
                            </button>
                          )
                        })}
                    </div>
                  ))}
                </div>
              )}
              {Array.isArray(pdfImgs) && pdfImgs.length > 0 ? (
                <div className="sticky bottom-2 mt-3 grid grid-cols-3 gap-2 rounded-2xl bg-white/95 p-1 backdrop-blur">
                  <button type="button" onClick={() => void onCopy()} className="flex items-center justify-center gap-1.5 rounded-xl bg-[#2272eb] py-3 text-[14px] font-extrabold text-white">
                    <Copy className="h-4 w-4" /> 이미지 복사
                  </button>
                  <button type="button" onClick={() => void onShare()} className="flex items-center justify-center gap-1.5 rounded-xl border border-[#2272eb] bg-white py-3 text-[14px] font-extrabold text-[#2272eb]">
                    <Share2 className="h-4 w-4" /> 카톡 보내기
                  </button>
                  <button type="button" onClick={() => void onSave()} className="flex items-center justify-center gap-1.5 rounded-xl bg-[#f1f5f9] py-3 text-[14px] font-extrabold text-[#475569]">
                    <Download className="h-4 w-4" /> 저장
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </>
      ) : null}

      {toast ? (
        <div className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-sm rounded-2xl bg-[#0e1e3a] px-4 py-3 text-center text-[14px] font-semibold text-white shadow-lg">{toast}</div>
      ) : null}
    </div>
  )
}

function LineRow({
  label,
  cells,
  removed,
  onToggle,
  cols
}: {
  label: string
  cells: ComboRow[][]
  removed: Set<string>
  onToggle: (id: string) => void
  cols: number
}): JSX.Element {
  return (
    <div className="grid items-center gap-x-2 border-b border-[#f1f5f9] py-2.5" style={{ gridTemplateColumns: `minmax(0,1.3fr) repeat(${cols}, minmax(0,1fr))` }}>
      <span className="min-w-0 break-words px-1 text-[14px] font-bold leading-snug text-[#0e1e3a]">{label || '이름 미상'}</span>
      {cells.map((list, d) => (
        <div key={d} className="flex min-w-0 flex-col items-end gap-1">
          {list.length === 0 ? (
            <span className="text-[13px] text-[#cbd5e1]">—</span>
          ) : (
            list.map((r) => {
              const off = removed.has(r.id)
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => onToggle(r.id)}
                  title={r.name}
                  className={['flex w-full flex-col items-end rounded-lg px-2 py-1 text-right', off ? 'bg-[#ffe4e6]' : 'bg-[#e8f3ff]'].join(' ')}
                >
                  <span className={['flex items-center gap-1 text-[14px] font-extrabold tabular-nums', off ? 'text-[#be123c] line-through' : 'text-[#1b64da]'].join(' ')}>
                    {off ? <X className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
                    {r.premiumWon !== null ? r.premiumWon.toLocaleString('ko-KR') : r.premium || '?'}
                  </span>
                  <span className="max-w-full truncate text-[11px] text-[#64748b]">{r.amount || ''}</span>
                </button>
              )
            })
          )}
        </div>
      ))}
    </div>
  )
}

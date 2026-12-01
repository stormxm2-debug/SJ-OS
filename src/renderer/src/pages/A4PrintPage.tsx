import { useMemo, useRef, useState } from 'react'
import { Printer, FileDown, Upload, X, Loader2, Images, RotateCw, Trash2 } from 'lucide-react'
import {
  loadItems,
  buildA4Pdf,
  downloadBytes,
  gridFor,
  type A4Item,
  type PerPage,
  type Orientation
} from '@renderer/services/files/a4PrintService'

/**
 * 서류 A4 인쇄/PDF — 이미지·PDF를 올리면 A4 한 장에 꽉 차게(비율 유지) 배치해
 * 바로 인쇄하거나 PDF로 저장한다. 파일은 브라우저 안에서만 처리된다.
 */
const PER_PAGE_OPTS: { v: PerPage; label: string }[] = [
  { v: 1, label: '1칸 (크게)' },
  { v: 2, label: '2칸' },
  { v: 4, label: '4칸' },
  { v: 6, label: '6칸' }
]

export default function A4PrintPage(): JSX.Element {
  const [items, setItems] = useState<A4Item[]>([])
  const [perPage, setPerPage] = useState<PerPage>(1)
  const [orientation, setOrientation] = useState<Orientation>('portrait')
  const [loading, setLoading] = useState(false)
  const [making, setMaking] = useState(false)
  const [msg, setMsg] = useState<string | undefined>()
  const [dragOver, setDragOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const { cols, rows } = gridFor(perPage, orientation)
  const perPageCount = cols * rows
  const pages = useMemo(() => {
    const out: A4Item[][] = []
    for (let i = 0; i < items.length; i += perPageCount) out.push(items.slice(i, i + perPageCount))
    return out
  }, [items, perPageCount])

  const addFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return
    setLoading(true)
    setMsg(undefined)
    const { items: got, skipped } = await loadItems(files)
    setItems((prev) => [...prev, ...got])
    setLoading(false)
    if (skipped.length > 0) setMsg(`지원하지 않는 파일은 건너뛰었습니다: ${skipped.join(', ')} (이미지·PDF만 가능)`)
  }

  const onPick = (e: React.ChangeEvent<HTMLInputElement>): void => {
    void addFiles(Array.from(e.target.files ?? []))
    e.target.value = ''
  }
  const onDrop = (e: React.DragEvent): void => {
    e.preventDefault()
    setDragOver(false)
    void addFiles(Array.from(e.dataTransfer.files ?? []))
  }

  const remove = (id: string): void => setItems((prev) => prev.filter((it) => it.id !== id))
  const move = (id: string, dir: -1 | 1): void =>
    setItems((prev) => {
      const i = prev.findIndex((it) => it.id === id)
      const j = i + dir
      if (i < 0 || j < 0 || j >= prev.length) return prev
      const next = [...prev]
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })
  const clearAll = (): void => setItems([])

  const savePdf = async (): Promise<void> => {
    if (items.length === 0) return
    setMaking(true)
    try {
      const bytes = await buildA4Pdf(items, perPage, orientation)
      const stamp = new Date().toISOString().slice(0, 10)
      downloadBytes(bytes, `SJ_A4_${stamp}.pdf`)
    } catch {
      setMsg('PDF를 만들지 못했습니다. 파일을 줄이거나 다시 시도해 주세요.')
    }
    setMaking(false)
  }

  const print = (): void => {
    if (items.length === 0) return
    window.print()
  }

  const pageStyle: React.CSSProperties = {
    aspectRatio: orientation === 'portrait' ? '210 / 297' : '297 / 210',
    gridTemplateColumns: `repeat(${cols}, 1fr)`,
    gridTemplateRows: `repeat(${rows}, 1fr)`
  }

  return (
    <div className="space-y-4">
      {/* 인쇄 전용 스타일 — 미리보기 영역만 A4로 인쇄 */}
      <style>{`
        @media print {
          @page { size: A4 ${orientation}; margin: 0; }
          body * { visibility: hidden !important; }
          #a4-print-root, #a4-print-root * { visibility: visible !important; }
          #a4-print-root { position: absolute; left: 0; top: 0; width: 100%; background: #fff; }
          #a4-print-root .a4-page {
            width: ${orientation === 'portrait' ? '210mm' : '297mm'};
            height: ${orientation === 'portrait' ? '297mm' : '210mm'};
            max-width: none !important; margin: 0 !important; box-shadow: none !important;
            border: 0 !important; border-radius: 0 !important; page-break-after: always;
          }
          #a4-print-root .a4-page:last-child { page-break-after: auto; }
        }
      `}</style>

      <div className="rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-2">
          <Printer className="h-5 w-5 text-[#0e1e3a]" />
          <h1 className="text-sm font-extrabold text-slate-100">서류 A4 인쇄 · PDF</h1>
        </div>
        <p className="mt-1 text-[12px] text-slate-500">
          사진·스캔·PDF를 올리면 A4 한 장에 꽉 차게(비율 유지) 배치해 바로 인쇄하거나 PDF로 저장합니다. 파일은 기기 안에서만 처리돼요.
        </p>

        {/* 업로드 */}
        <div
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={onDrop}
          className={['mt-3 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-7 text-center transition', dragOver ? 'border-indigo-400 bg-indigo-50' : 'border-slate-700 bg-slate-950'].join(' ')}
        >
          <Images className="h-7 w-7 text-slate-400" />
          <p className="mt-2 text-[13px] font-semibold text-slate-200">파일을 끌어다 놓거나 아래 버튼으로 선택</p>
          <p className="text-[11px] text-slate-500">이미지(JPG·PNG 등) · PDF · 여러 개 가능</p>
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-[#0e1e3a] px-4 py-2.5 text-[13px] font-bold text-white hover:opacity-90"
          >
            <Upload className="h-4 w-4" /> 파일 선택
          </button>
          <input ref={inputRef} type="file" accept="image/*,application/pdf" multiple className="hidden" onChange={onPick} />
        </div>

        {msg ? <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[12px] text-amber-800">{msg}</p> : null}

        {/* 컨트롤 */}
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-semibold text-slate-500">한 장에</span>
            {PER_PAGE_OPTS.map((o) => (
              <button
                key={o.v}
                type="button"
                onClick={() => setPerPage(o.v)}
                className={['rounded-full px-3 py-1.5 text-[12px] font-semibold transition', perPage === o.v ? 'bg-indigo-50 text-indigo-700 ring-2 ring-indigo-400' : 'border border-slate-800 bg-white text-slate-400 hover:text-slate-200'].join(' ')}
              >
                {o.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setOrientation((o) => (o === 'portrait' ? 'landscape' : 'portrait'))}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-800 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-300 hover:bg-slate-950"
          >
            <RotateCw className="h-3.5 w-3.5" /> {orientation === 'portrait' ? '세로' : '가로'}
          </button>
          {items.length > 0 ? (
            <button type="button" onClick={clearAll} className="ml-auto inline-flex items-center gap-1 rounded-full border border-slate-800 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-400 hover:text-rose-600">
              <Trash2 className="h-3.5 w-3.5" /> 전체 지우기
            </button>
          ) : null}
        </div>

        {/* 액션 */}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={print}
            disabled={items.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#0e1e3a] px-4 py-2.5 text-[13px] font-bold text-white hover:opacity-90 disabled:opacity-50"
          >
            <Printer className="h-4 w-4" /> 인쇄
          </button>
          <button
            type="button"
            onClick={() => void savePdf()}
            disabled={items.length === 0 || making}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-white px-4 py-2.5 text-[13px] font-bold text-[#0e1e3a] hover:bg-slate-950 disabled:opacity-50"
          >
            {making ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileDown className="h-4 w-4" />} PDF 저장
          </button>
          {loading ? (
            <span className="inline-flex items-center gap-1.5 text-[12px] text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> 파일 불러오는 중…
            </span>
          ) : items.length > 0 ? (
            <span className="inline-flex items-center text-[12px] text-slate-500">총 {items.length}개 · {pages.length}장</span>
          ) : null}
        </div>
      </div>

      {/* 썸네일(순서 조정·삭제) — 인쇄에는 안 나옴 */}
      {items.length > 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-white p-3 shadow-sm">
          <p className="mb-2 text-[11px] font-semibold text-slate-500">불러온 파일 ({items.length}) — 순서 조정·삭제</p>
          <div className="flex flex-wrap gap-2">
            {items.map((it, idx) => (
              <div key={it.id} className="group relative h-24 w-20 overflow-hidden rounded-lg border border-slate-700 bg-slate-950">
                <img src={it.dataUrl} alt={it.name} className="h-full w-full object-contain" />
                <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-black/55 px-1 py-0.5">
                  <button type="button" onClick={() => move(it.id, -1)} disabled={idx === 0} className="text-[11px] font-bold text-white disabled:opacity-30" aria-label="앞으로">‹</button>
                  <span className="text-[10px] text-white/90">{idx + 1}</span>
                  <button type="button" onClick={() => move(it.id, 1)} disabled={idx === items.length - 1} className="text-[11px] font-bold text-white disabled:opacity-30" aria-label="뒤로">›</button>
                </div>
                <button type="button" onClick={() => remove(it.id)} className="absolute right-0.5 top-0.5 rounded-full bg-black/55 p-0.5 text-white opacity-0 transition group-hover:opacity-100" aria-label="삭제">
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* 미리보기(= 인쇄 대상) */}
      {items.length > 0 ? (
        <div id="a4-print-root" className="space-y-4">
          {pages.map((pageItems, pi) => (
            <div
              key={pi}
              className="a4-page mx-auto grid w-full gap-[2%] rounded-xl border border-slate-800 bg-white p-[2.8%] shadow-sm"
              style={{ ...pageStyle, maxWidth: orientation === 'portrait' ? 460 : 640 }}
            >
              {pageItems.map((it) => (
                <div key={it.id} className="flex items-center justify-center overflow-hidden">
                  <img src={it.dataUrl} alt={it.name} className="max-h-full max-w-full object-contain" />
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

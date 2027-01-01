import { useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { ArrowLeft, ArrowRight, FileText, Image as ImageIcon, Sparkles, UploadCloud, X } from 'lucide-react'
import { fileSizeIssue } from '@renderer/services/insurance-claim/claimExpertService'
import {
  addClaimAttachedFiles,
  clearClaimAttachedFiles,
  isClaimDocFile,
  removeClaimAttachedFile,
  useClaimWorkspace
} from '@renderer/services/insurance-claim/claimWorkspaceStore'
import { ClaimStepHeading } from './ClaimStepBar'

/**
 * Step 3 — 서류 첨부 · AI 분석 (선택).
 *
 * 사진·PDF 서류를 여기서 바로 올리고 목록·삭제한다. 올린 서류는 공용 메모리 저장소
 * (claimWorkspaceStore.attachedFiles)에만 있고, [AI로 서류 판독하기] 를 누르면 청구비서
 * 화면으로 이동해 같은 서류로 AI 정밀 분석을 시작한다. 서류를 붙이지 않아도
 * [건너뛰고 동의·서명·PDF →] 로 Step 4에서 청구서를 만들 수 있다.
 */
export interface ClaimDocsStepProps {
  /** [AI로 서류 판독하기 →] — 청구비서 화면으로 이동 */
  onAnalyze: () => void
  /** [건너뛰고 동의·서명·PDF →] */
  onSkip: () => void
  /** [← 이전] */
  onPrev: () => void
}

function formatMb(bytes: number): string {
  return (bytes / 1024 / 1024).toFixed(1)
}

export default function ClaimDocsStep({ onAnalyze, onSkip, onPrev }: ClaimDocsStepProps): JSX.Element {
  const ws = useClaimWorkspace()
  const files = ws.attachedFiles
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragOver, setDragOver] = useState(false)

  const totalMb = formatMb(files.reduce((n, f) => n + f.size, 0))
  const sizeIssues = files.map(fileSizeIssue).filter((m): m is string => Boolean(m))

  const addFiles = (incoming: FileList | File[] | null | undefined): void => {
    if (!incoming) return
    const ok = Array.from(incoming).filter((f) => isClaimDocFile(f))
    if (ok.length > 0) addClaimAttachedFiles(ok)
  }
  const onPick = (e: ChangeEvent<HTMLInputElement>): void => {
    addFiles(e.target.files)
    e.target.value = ''
  }
  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    setDragOver(false)
    addFiles(e.dataTransfer.files)
  }

  const analyzeDisabled = files.length === 0 || sizeIssues.length > 0
  const prevBtnCls =
    'inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border border-[#cbd5e1] bg-white px-4 py-2.5 text-[14.5px] font-bold text-[#334155] hover:bg-[#f1f5f9] sm:w-auto'
  // 서류가 없으면 [건너뛰고 …] 가 주 버튼(파란색), 서류가 있으면 [AI로 서류 판독하기] 가 주 버튼이 된다.
  const skipBtnCls = [
    'inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-[15px] font-extrabold transition sm:w-auto',
    files.length === 0
      ? 'bg-[#2272eb] text-white hover:brightness-110'
      : 'border border-[#93c5fd] bg-[#e8f3ff] text-[#1957c2] hover:border-[#2272eb] hover:bg-[#dbeafe]'
  ].join(' ')
  const analyzeBtnCls = [
    'inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl px-5 py-3 text-[15px] font-extrabold transition sm:w-auto',
    analyzeDisabled ? 'cursor-not-allowed border border-[#e2e8f0] bg-[#f1f5f9] text-[#64748b]' : 'bg-[#2272eb] text-white hover:brightness-110'
  ].join(' ')
  const flow: { n: number; title: string; desc: string }[] = [
    { n: 1, title: '서류 올리기', desc: '영수증·진단서 사진이나 PDF' },
    { n: 2, title: 'AI 판독', desc: '청구비서가 받을 돈을 계산' },
    { n: 3, title: '4단계로 자동 연결', desc: '[이 결과로 청구서 만들기 →]' }
  ]

  return (
    <section className="rounded-[22px] border border-[#e2e8f0] bg-white p-4 text-[#0e1e3a] sm:p-5" aria-label="서류 첨부 · AI 분석">
      <ClaimStepHeading
        step={3}
        title="서류 올리기 (선택)"
        desc="서류 없이도 청구서는 만들 수 있어요. 올리면 AI가 판독해 받을 돈까지 계산합니다."
      />

      {/* 이렇게 이어져요 — 3단계 흐름 (예전 긴 설명 문단 대신) */}
      <ol className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3" aria-label="서류 판독 흐름">
        {flow.map((f) => (
          <li key={f.n} className="flex items-center gap-2.5 rounded-xl bg-[#f1f5f9] px-3 py-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-[12px] font-black text-[#2272eb]">
              {f.n}
            </span>
            <span className="min-w-0">
              <span className="block text-[13.5px] font-extrabold text-[#0e1e3a]">{f.title}</span>
              <span className="block truncate text-[12px] text-[#64748b]">{f.desc}</span>
            </span>
          </li>
        ))}
      </ol>

      {/* 드롭존 */}
      <div
        role="button"
        tabIndex={0}
        aria-label="서류 첨부 — PDF·사진을 끌어다 놓거나 클릭해서 선택"
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            inputRef.current?.click()
          }
        }}
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        className={[
          'mt-3 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-8 text-center transition',
          dragOver
            ? 'border-[#2272eb] bg-[#e8f3ff]'
            : 'border-[#cbd5e1] bg-[#f8fafc] hover:border-[#7ab0f5] hover:bg-[#f5f9ff]'
        ].join(' ')}
      >
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#e8f3ff]">
          <UploadCloud className="h-6 w-6 text-[#2272eb]" />
        </span>
        <div className="text-[15px] font-extrabold text-[#0e1e3a] [word-break:keep-all]">
          PDF·사진을 여기로 끌어다 놓거나 <span className="whitespace-nowrap text-[#1b64da]">클릭해서 선택</span>
        </div>
        <div className="text-[12.5px] leading-5 text-[#64748b]">
          증권 · 약관 · 진단서 · 입퇴원확인서 · 진료비 영수증 — PDF·사진 여러 개 가능
          <br />
          PDF는 파일당 8MB · 사진은 자동 압축
        </div>
      </div>
      <input ref={inputRef} type="file" accept="application/pdf,image/*" multiple onChange={onPick} className="hidden" />

      {/* 올린 서류 목록 */}
      {files.length > 0 ? (
        <div className="mt-3 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[12.5px]">
            <span className="font-medium text-[#64748b]">
              올린 서류 <b className="text-[#0e1e3a]">{files.length}개</b> · {totalMb}MB
            </span>
            <button
              type="button"
              onClick={() => clearClaimAttachedFiles()}
              className="inline-flex min-h-[36px] items-center rounded-lg px-2 text-[12.5px] font-bold text-[#475569] hover:bg-[#f1f5f9] hover:text-rose-600"
            >
              모두 지우기
            </button>
          </div>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-label="첨부한 서류">
            {files.map((f, i) => {
              const isPdf = f.type === 'application/pdf'
              const issue = fileSizeIssue(f)
              return (
                <li
                  key={`${f.name}:${f.size}:${i}`}
                  className={[
                    'flex min-h-[52px] items-center gap-2 rounded-xl border px-3 py-2',
                    issue ? 'border-[#fda4af] bg-rose-50' : 'border-[#e2e8f0] bg-white'
                  ].join(' ')}
                >
                  <span
                    className={[
                      'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                      isPdf ? 'bg-rose-50 text-rose-600' : 'bg-sky-50 text-sky-600'
                    ].join(' ')}
                    aria-hidden="true"
                  >
                    {isPdf ? <FileText className="h-4 w-4" /> : <ImageIcon className="h-4 w-4" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-bold text-[#0e1e3a]">{f.name}</div>
                    <div className={['text-[12px]', issue ? 'font-bold text-rose-600' : 'text-[#64748b]'].join(' ')}>
                      {formatMb(f.size)}MB{issue ? ' · 용량 초과' : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`${f.name} 삭제`}
                    onClick={() => removeClaimAttachedFile(i)}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[#475569] hover:bg-[#f1f5f9] hover:text-rose-600"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      ) : null}

      {sizeIssues.length > 0 ? (
        <div role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] leading-5 text-rose-700">
          {sizeIssues[0]}
        </div>
      ) : null}

      {/* 청구비서 AI 판독 결과가 연결돼 있으면 요약 */}
      {ws.analysisDocs.length > 0 ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-xl border border-[#b3d4ff] bg-[#e8f3ff] px-3 py-2 text-[13px] font-semibold text-[#1957c2]">
          <span>최근 AI 판독 결과 연결됨</span>
          <span className="text-[#1b64da]">· 판독 서류 {ws.analysisDocs.length}건</span>
          {ws.analysisGrandTotal != null ? (
            <span className="text-[#1b64da]">· 예상 {ws.analysisGrandTotal.toLocaleString('ko-KR')}원</span>
          ) : null}
        </div>
      ) : null}

      <p className="mt-3 text-[12.5px] leading-5 text-[#64748b]">서류는 분석 후 폐기되며 서버에 저장되지 않습니다.</p>

      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
        <button type="button" onClick={onPrev} className={prevBtnCls}>
          <ArrowLeft className="h-4 w-4" /> 이전
        </button>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <button type="button" onClick={onSkip} className={skipBtnCls}>
            건너뛰고 동의·서명·PDF <ArrowRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onAnalyze}
            disabled={analyzeDisabled}
            title={analyzeDisabled ? '서류를 1개 이상 올리면 AI 판독으로 넘어갈 수 있습니다' : undefined}
            className={analyzeBtnCls}
          >
            <Sparkles className="h-4 w-4" /> AI로 서류 판독하기
          </button>
        </div>
      </div>
    </section>
  )
}

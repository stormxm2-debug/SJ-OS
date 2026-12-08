import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  GraduationCap,
  Upload,
  Video,
  FileText,
  Loader2,
  Sparkles,
  Trash2,
  ChevronLeft,
  Film
} from 'lucide-react'
import { useSession } from '@renderer/navigation/SessionContext'
import {
  analyzeTraining,
  uploadTrainingVideo,
  saveTrainingMaterial,
  listTrainingMaterials,
  deleteTrainingMaterial,
  type TrainingAnalysis,
  type TrainingMaterial
} from '@renderer/services/commercial/trainingService'

type Tab = 'video' | 'youtube' | 'text'

/**
 * AI 교육자료 스튜디오 — 영상/유튜브 대본/텍스트를 올리면 AI가 전체를 세밀하게 분석해
 * FC가 알아먹기 쉬운 교육자료(요약·상세분석·용어풀이·현장적용·멘트·주의·퀴즈)로 만든다.
 * 결과는 전 직원이 보는 교육 라이브러리에 저장된다.
 */
export default function TrainingStudioPage(): JSX.Element {
  const { session } = useSession()
  const [tab, setTab] = useState<Tab>('video')
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState<string>('')
  const [err, setErr] = useState<string | null>(null)

  const [title, setTitle] = useState('')
  const [ytUrl, setYtUrl] = useState('')
  const [ytScript, setYtScript] = useState('')
  const [plainText, setPlainText] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)

  const [result, setResult] = useState<{ analysis: TrainingAnalysis; transcript?: string } | null>(null)
  const [library, setLibrary] = useState<TrainingMaterial[]>([])
  const [viewing, setViewing] = useState<TrainingMaterial | null>(null)

  const loadLib = async (): Promise<void> => {
    const res = await listTrainingMaterials()
    if (res.ok) setLibrary(res.items)
  }
  useEffect(() => {
    void loadLib()
  }, [])

  const reset = (): void => {
    setTitle('')
    setYtUrl('')
    setYtScript('')
    setPlainText('')
    setFile(null)
    if (fileRef.current) fileRef.current.value = ''
  }

  const run = async (): Promise<void> => {
    setErr(null)
    setResult(null)
    setBusy(true)
    try {
      let analysisRes
      let storagePath: string | undefined
      let sourceUrl: string | undefined
      let sourceType: 'video' | 'youtube' | 'text' = tab

      if (tab === 'video') {
        if (!file) {
          setErr('분석할 영상 파일을 선택해주세요.')
          setBusy(false)
          return
        }
        if (file.size > 25 * 1024 * 1024) {
          setErr('영상이 25MB를 넘습니다. 더 짧은 구간(또는 압축본)으로 올려주세요.')
          setBusy(false)
          return
        }
        setStep('영상 업로드 중…')
        const up = await uploadTrainingVideo(file)
        if (!up.ok || !up.path) {
          setErr(up.error ?? '업로드에 실패했습니다.')
          setBusy(false)
          return
        }
        storagePath = up.path
        setStep('AI가 음성을 전사하고 세밀하게 분석 중… (1~2분)')
        analysisRes = await analyzeTraining({ source: 'video', storagePath: up.path, title: title.trim() || file.name })
      } else if (tab === 'youtube') {
        if (!ytScript.trim()) {
          setErr('유튜브는 대본(자막)을 붙여넣어 주세요. (영상 파일을 올리면 자동 전사됩니다)')
          setBusy(false)
          return
        }
        sourceUrl = ytUrl.trim() || undefined
        setStep('AI가 대본을 세밀하게 분석 중…')
        analysisRes = await analyzeTraining({ source: 'youtube', url: ytUrl.trim(), transcript: ytScript.trim(), title: title.trim() })
      } else {
        if (!plainText.trim()) {
          setErr('분석할 내용을 입력해주세요.')
          setBusy(false)
          return
        }
        setStep('AI가 내용을 세밀하게 분석 중…')
        analysisRes = await analyzeTraining({ source: 'text', text: plainText.trim(), title: title.trim() })
      }

      if (!analysisRes.ok || !analysisRes.analysis) {
        setErr(analysisRes.error ?? '분석에 실패했습니다.')
        setBusy(false)
        return
      }
      const analysis = analysisRes.analysis
      setResult({ analysis, transcript: analysisRes.transcript })

      // 교육 라이브러리에 저장
      setStep('교육자료 저장 중…')
      const finalTitle = (title.trim() || analysis.title || '제목 없는 교육자료').slice(0, 200)
      await saveTrainingMaterial({
        title: finalTitle,
        sourceType,
        sourceUrl,
        storagePath,
        transcript: analysisRes.transcript,
        analysis,
        ownerName: session.name
      })
      reset()
      void loadLib()
    } finally {
      setBusy(false)
      setStep('')
    }
  }

  const onDelete = async (m: TrainingMaterial): Promise<void> => {
    if (!window.confirm(`'${m.title}' 교육자료를 삭제할까요?`)) return
    const res = await deleteTrainingMaterial(m.id)
    if (res.ok) {
      setViewing((v) => (v?.id === m.id ? null : v))
      void loadLib()
    } else {
      window.alert(res.error ?? '삭제에 실패했습니다.')
    }
  }

  // 상세 보기 화면
  if (viewing) {
    return (
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => setViewing(null)}
          className="inline-flex items-center gap-1 rounded-lg border border-[#cbd5e1] bg-white px-3 py-1.5 text-[13px] font-semibold text-[#334155] hover:bg-[#f1f5f9]"
        >
          <ChevronLeft className="h-4 w-4" /> 목록으로
        </button>
        <AnalysisView title={viewing.title} analysis={viewing.analysis} meta={`${viewing.ownerName ?? ''} · ${new Date(viewing.createdAt).toLocaleDateString('ko-KR')}`} transcript={viewing.transcript ?? undefined} />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-[#0e1e3a]">
          <GraduationCap className="h-5 w-5 text-[#4f46e5]" /> AI 교육자료 스튜디오
        </h1>
        <p className="mt-0.5 text-xs text-[#64748b]">영상·대본을 올리면 AI가 전체를 세밀하게 분석해 FC가 알아먹기 쉬운 교육자료로 만들어 줍니다.</p>
      </div>

      {/* 입력 패널 */}
      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm">
        <div className="mb-3 inline-flex rounded-xl border border-[#e2e8f0] bg-[#f1f5f9] p-1">
          {([
            ['video', '영상 업로드', Film],
            ['youtube', '유튜브·대본', Video],
            ['text', '텍스트', FileText]
          ] as [Tab, string, typeof Film][]).map(([t, label, Icon]) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={['inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-bold transition', tab === t ? 'bg-[#0e1e3a] text-white' : 'text-[#475569] hover:text-[#0e1e3a]'].join(' ')}
            >
              <Icon className="h-3.5 w-3.5" /> {label}
            </button>
          ))}
        </div>

        <div className="space-y-3">
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="교육자료 제목 (비우면 AI가 지어줍니다)"
            className="w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-sm text-[#0e1e3a] outline-none focus:border-[#4f46e5]"
          />

          {tab === 'video' ? (
            <div>
              <input ref={fileRef} type="file" accept="video/*,audio/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="hidden" />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[#cbd5e1] bg-[#f8fafc] px-4 py-6 text-sm font-semibold text-[#475569] hover:border-[#4f46e5] hover:text-[#4f46e5]"
              >
                <Upload className="h-5 w-5" />
                {file ? `${file.name} (${(file.size / 1024 / 1024).toFixed(1)}MB)` : '영상 파일 선택 (최대 25MB · 릴스 다운로드본도 OK)'}
              </button>
              <p className="mt-1 text-[11px] text-[#94a3b8]">짧은 클립(1~3분)일수록 빠르고 정확합니다. 음성이 또렷한 영상을 권장해요.</p>
            </div>
          ) : tab === 'youtube' ? (
            <div className="space-y-2">
              <input
                value={ytUrl}
                onChange={(e) => setYtUrl(e.target.value)}
                placeholder="유튜브 링크 (선택)"
                className="w-full rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-sm text-[#0e1e3a] outline-none focus:border-[#4f46e5]"
              />
              <textarea
                value={ytScript}
                onChange={(e) => setYtScript(e.target.value)}
                rows={6}
                placeholder="영상 자막/대본을 붙여넣어 주세요. (유튜브 '스크립트 표시'에서 복사)"
                className="w-full resize-y rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-sm leading-6 text-[#0e1e3a] outline-none focus:border-[#4f46e5]"
              />
              <p className="text-[11px] text-[#94a3b8]">유튜브는 자막을 붙여넣으면 분석됩니다. 자막이 없으면 영상 파일을 ‘영상 업로드’로 올려주세요.</p>
            </div>
          ) : (
            <textarea
              value={plainText}
              onChange={(e) => setPlainText(e.target.value)}
              rows={7}
              placeholder="교육할 글·대본·메모를 붙여넣어 주세요."
              className="w-full resize-y rounded-xl border border-[#cbd5e1] bg-white px-3 py-2.5 text-sm leading-6 text-[#0e1e3a] outline-none focus:border-[#4f46e5]"
            />
          )}

          {err ? <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[13px] font-medium text-rose-700">{err}</div> : null}

          <button
            type="button"
            onClick={() => void run()}
            disabled={busy}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#4f46e5] px-4 py-3 text-sm font-extrabold text-white transition hover:brightness-110 disabled:opacity-60"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {busy ? step || '처리 중…' : 'AI 교육자료 만들기'}
          </button>
        </div>
      </div>

      {/* 방금 만든 결과 */}
      {result ? <AnalysisView title={result.analysis.title ?? title ?? '교육자료'} analysis={result.analysis} transcript={result.transcript} fresh /> : null}

      {/* 교육 라이브러리 */}
      <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 shadow-sm">
        <div className="mb-2 text-sm font-bold text-[#0e1e3a]">교육 라이브러리 <span className="text-[12px] font-semibold text-[#64748b]">{library.length}개</span></div>
        {library.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-[#94a3b8]">아직 만든 교육자료가 없습니다. 위에서 영상이나 대본을 올려 보세요.</p>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {library.map((m) => (
              <div key={m.id} className="flex items-start justify-between gap-2 rounded-xl border border-[#e2e8f0] bg-[#f8fafc] p-3">
                <button type="button" onClick={() => setViewing(m)} className="min-w-0 flex-1 text-left">
                  <div className="truncate text-[14px] font-bold text-[#0e1e3a]">{m.title}</div>
                  <div className="mt-0.5 line-clamp-2 text-[12px] text-[#475569]">{m.analysis?.oneLine ?? ''}</div>
                  <div className="mt-1 text-[11px] text-[#94a3b8]">
                    {m.sourceType === 'video' ? '🎬 영상' : m.sourceType === 'youtube' ? '▶️ 유튜브' : '📝 텍스트'} · {m.ownerName ?? ''} · {new Date(m.createdAt).toLocaleDateString('ko-KR')}
                  </div>
                </button>
                {m.ownerStaffId === session.id ? (
                  <button type="button" onClick={() => void onDelete(m)} aria-label="삭제" className="shrink-0 rounded-lg p-1 text-[#94a3b8] hover:text-rose-500">
                    <Trash2 className="h-4 w-4" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** 분석 결과(교육자료) 렌더 — 요약·상세·용어·현장적용·멘트·주의·퀴즈·타임라인. */
function AnalysisView({
  title,
  analysis,
  transcript,
  meta,
  fresh
}: {
  title: string
  analysis: TrainingAnalysis | null
  transcript?: string
  meta?: string
  fresh?: boolean
}): JSX.Element {
  const [showScript, setShowScript] = useState(false)
  if (!analysis) return <div className="rounded-2xl border border-[#e2e8f0] bg-white p-4 text-[13px] text-[#64748b]">분석 내용이 없습니다.</div>
  const a = analysis
  return (
    <div className="space-y-3 rounded-2xl border border-[#c7d2fe] bg-white p-4 shadow-sm">
      {fresh ? <div className="inline-flex items-center gap-1 rounded-full bg-[#eef2ff] px-2.5 py-1 text-[11px] font-bold text-[#4338ca]"><Sparkles className="h-3 w-3" /> 방금 생성됨 · 라이브러리에 저장됨</div> : null}
      <div>
        <h2 className="text-lg font-extrabold text-[#0e1e3a]">{title}</h2>
        {meta ? <div className="text-[11px] text-[#94a3b8]">{meta}</div> : null}
        {a.oneLine ? <p className="mt-1 rounded-lg bg-[#f1f5f9] px-3 py-2 text-[13px] font-semibold text-[#334155]">💡 {a.oneLine}</p> : null}
      </div>

      <Section title="핵심 요약" color="#4f46e5">
        {a.summary?.length ? (
          <ul className="space-y-1">
            {a.summary.map((s, i) => (
              <li key={i} className="flex gap-1.5 text-[13px] text-[#0e1e3a]"><span className="font-bold text-[#4f46e5]">{i + 1}.</span> {s}</li>
            ))}
          </ul>
        ) : <Empty />}
      </Section>

      <Section title="전체 상세 분석" color="#0e1e3a">
        {a.detailed?.length ? (
          <div className="space-y-2">
            {a.detailed.map((d, i) => (
              <div key={i} className="rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-2.5">
                <div className="text-[13px] font-bold text-[#0e1e3a]">{d.heading}</div>
                <div className="mt-0.5 whitespace-pre-wrap text-[13px] leading-6 text-[#334155]">{d.body}</div>
              </div>
            ))}
          </div>
        ) : <Empty />}
      </Section>

      {a.terms?.length ? (
        <Section title="쉬운 말 풀이" color="#0e7490">
          <div className="space-y-1">
            {a.terms.map((t, i) => (
              <div key={i} className="flex flex-wrap gap-1.5 text-[13px]">
                <span className="rounded bg-[#e0f2fe] px-1.5 py-0.5 font-bold text-[#075985]">{t.term}</span>
                <span className="text-[#334155]">→ {t.easy}</span>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      {a.fieldUse?.length ? (
        <Section title="현장 적용 포인트" color="#047857">
          <ul className="space-y-1">
            {a.fieldUse.map((s, i) => <li key={i} className="flex gap-1.5 text-[13px] text-[#0e1e3a]"><span className="text-[#047857]">✓</span> {s}</li>)}
          </ul>
        </Section>
      ) : null}

      {a.scripts?.length ? (
        <Section title="고객 응대 멘트" color="#b45309">
          <div className="space-y-1.5">
            {a.scripts.map((s, i) => <p key={i} className="rounded-lg bg-[#fffbeb] px-3 py-2 text-[13px] leading-6 text-[#92400e]">“{s}”</p>)}
          </div>
        </Section>
      ) : null}

      {a.cautions?.length ? (
        <Section title="주의할 점" color="#be123c">
          <ul className="space-y-1">
            {a.cautions.map((s, i) => <li key={i} className="flex gap-1.5 text-[13px] text-[#9f1239]"><span>⚠️</span> {s}</li>)}
          </ul>
        </Section>
      ) : null}

      {a.quiz?.length ? (
        <Section title="이해도 퀴즈" color="#6d28d9">
          <div className="space-y-2">
            {a.quiz.map((q, i) => <QuizItem key={i} idx={i} q={q.q} ans={q.a} />)}
          </div>
        </Section>
      ) : null}

      {a.timeline?.length ? (
        <Section title="구간별 요점" color="#475569">
          <div className="space-y-1">
            {a.timeline.map((t, i) => (
              <div key={i} className="flex gap-2 text-[13px]"><span className="shrink-0 font-bold tabular-nums text-[#4f46e5]">{t.time}</span><span className="text-[#334155]">{t.point}</span></div>
            ))}
          </div>
        </Section>
      ) : null}

      {transcript ? (
        <div>
          <button type="button" onClick={() => setShowScript((v) => !v)} className="text-[12px] font-semibold text-[#4f46e5] hover:underline">
            {showScript ? '전사 원문 접기' : '전사 원문 보기'}
          </button>
          {showScript ? <pre className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-[#e2e8f0] bg-[#f8fafc] p-2.5 text-[12px] leading-5 text-[#475569]">{transcript}</pre> : null}
        </div>
      ) : null}
    </div>
  )
}

function Section({ title, color, children }: { title: string; color: string; children: ReactNode }): JSX.Element {
  return (
    <div>
      <div className="mb-1 text-[12px] font-extrabold" style={{ color }}>{title}</div>
      {children}
    </div>
  )
}
function Empty(): JSX.Element {
  return <p className="text-[12px] text-[#94a3b8]">내용 없음</p>
}
function QuizItem({ idx, q, ans }: { idx: number; q: string; ans: string }): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="rounded-lg border border-[#e2e8f0] bg-white p-2.5">
      <div className="text-[13px] font-semibold text-[#0e1e3a]">Q{idx + 1}. {q}</div>
      <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 text-[12px] font-semibold text-[#6d28d9] hover:underline">{open ? '정답 숨기기' : '정답 보기'}</button>
      {open ? <div className="mt-1 rounded bg-[#f5f3ff] px-2 py-1.5 text-[13px] text-[#5b21b6]">{ans}</div> : null}
    </div>
  )
}

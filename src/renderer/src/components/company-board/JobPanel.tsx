import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, Copy, Loader2, X } from 'lucide-react'
import MessageBody from '@renderer/components/ui/MessageBody'
import { agentOf } from '@renderer/services/ai-room/aiRoomService'
import { STAGE_LABEL, kstDateText, kstTimeText, type JobEvent, type JobSummary } from '@renderer/services/company-board/boardModel'
import { answerAsRecommended, answerJob, decideJob, loadJob, retryJob, stopJob, type JobDetail, type Result } from '@renderer/services/company-board/companyBoardService'
import QuestionForm from './QuestionForm'
import { BTN_BAD, BTN_MAIN, BTN_SUB, FIELD, FOCUS, STAGE_TONE } from './ui'

const when = (iso: string): string => {
  const t = new Date(iso).getTime()
  return `${kstDateText(t).slice(5).replace('-', '.')} ${kstTimeText(t)}`
}

function Fold({ title, open, children }: { title: string; open?: boolean; children: ReactNode }): JSX.Element {
  return (
    <details open={open} className="group border-t border-[#e2e8f0]">
      <summary className={`flex min-h-[44px] cursor-pointer list-none items-center justify-between rounded-lg text-[14.5px] font-extrabold text-[#0e1e3a] ${FOCUS}`}>
        {title}<ChevronDown aria-hidden className="h-4 w-4 text-[#64748b] transition-transform group-open:rotate-180" />
      </summary>
      <div className="pb-4">{children}</div>
    </details>
  )
}

/** 고른 일 한 건 — 답하기·결재·결과·지나온 길 */
export default function JobPanel({ job, events, canOpenDevRequests, onOpenDevRequests, onClose, onChanged }: {
  job: JobSummary
  events: JobEvent[]
  canOpenDevRequests: boolean
  onOpenDevRequests: () => void
  onClose: () => void
  onChanged: () => void
}): JSX.Element {
  const [detail, setDetail] = useState<JobDetail | null>(null)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [revising, setRevising] = useState(false)
  const [note, setNote] = useState('')
  const [copied, setCopied] = useState(false)
  const head = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    head.current?.scrollIntoView({ block: 'nearest' })
    setDetail(null)
    setError('')
    setRevising(false)
    setNote('')
  }, [job.id])

  useEffect(() => {
    let active = true
    void loadJob(job.id).then((r) => {
      if (!active) return
      setLoadError(r.ok ? '' : r.error)
      if (r.ok) setDetail(r.data)
    })
    return () => { active = false }
  }, [job.id, job.stage, job.currentNote, events.length])

  const run = async (work: Promise<Result<unknown>>): Promise<void> => {
    setBusy(true)
    setError('')
    const r = await work
    setBusy(false)
    if (r.ok) { setRevising(false); setNote('') }
    else setError(r.error)
    onChanged()
  }
  const copy = async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      setError('복사하지 못했습니다. 글을 길게 눌러 직접 복사해 주세요.')
    }
  }

  const finished = ['done', 'stopped', 'failed'].includes(job.stage)
  const outputs = detail?.steps.filter((s) => s.output) ?? []
  // 저장된 질문이 지금 단계의 것일 때만 답하는 칸을 연다(다시 읽는 사이의 옛 내용 방지).
  const asking = job.stage === 'asking' && detail && detail.questions.length > 0
  const approving = job.stage === 'approval' && detail?.plan

  return (
    <section aria-label="고른 일" className="rounded-[22px] border-2 border-[#2272eb] bg-white p-5 text-[#0e1e3a]">
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 ref={head} className="scroll-mt-24 break-words text-[18px] font-extrabold leading-snug text-[#0e1e3a]">
            {job.title || '제목 없음'}
            <span className={`ml-2 inline-block rounded-lg px-2 py-0.5 align-middle text-[13px] font-extrabold ${STAGE_TONE[job.stage]}`}>{STAGE_LABEL[job.stage]}</span>
          </h2>
          {job.source === 'ceo' ? <p className="mt-1 whitespace-pre-wrap break-words text-[14.5px] text-[#475569]">{job.command}</p> : null}
        </div>
        <button type="button" onClick={onClose} aria-label="닫기" className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#475569] hover:bg-[#f1f5f9] ${FOCUS}`}><X aria-hidden className="h-5 w-5" /></button>
      </header>

      {error || loadError ? <p role="alert" className="mt-3 rounded-xl bg-[#ffe4e6] px-3 py-2 text-[14px] font-bold text-[#be123c]">{error || loadError}</p> : null}
      {!detail && !loadError ? <p className="mt-4 flex items-center gap-2 text-[14px] text-[#64748b]"><Loader2 aria-hidden className="h-4 w-4 animate-spin motion-reduce:animate-none" />불러오는 중</p> : null}

      <div className="mt-4 space-y-4">
        {asking ? (
          <QuestionForm
            key={`${job.id}-${detail.askRound}`} questions={detail.questions} round={detail.askRound} busy={busy}
            onSend={(a, n) => void run(answerJob(job.id, a, n))} onRecommended={() => void run(answerAsRecommended(job.id))}
          />
        ) : null}

        {approving ? (
          <div>
            <MessageBody text={detail.plan ?? ''} />
            <p className="mt-4 rounded-xl bg-[#fef3c7] px-3 py-2.5 text-[14px] font-bold text-[#92400e]">
              {job.track === 'dev' ? '승인하면 개발 요청함에 등록됩니다. 앱은 바로 바뀌지 않습니다.' : '승인하면 AI 팀이 바로 시작해 끝까지 진행합니다.'}
            </p>
            {revising ? (
              <form className="mt-3" onSubmit={(e) => { e.preventDefault(); void run(decideJob(job.id, detail.planVersion, 'revise', note)) }}>
                <label className="block text-[14px] font-bold text-[#475569]">어디를 어떻게 고칠까요?
                  <textarea autoFocus value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} className={`${FIELD} mt-1.5 block w-full font-normal`} />
                </label>
                <div className="mt-2 flex gap-2">
                  <button type="submit" disabled={busy || !note.trim()} className={BTN_MAIN}>{busy ? '보내는 중' : '고쳐서 다시 올려 줘'}</button>
                  <button type="button" disabled={busy} onClick={() => setRevising(false)} className={BTN_SUB}>취소</button>
                </div>
              </form>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => void run(decideJob(job.id, detail.planVersion, 'approve'))} className={BTN_MAIN}>{busy ? '처리 중' : '승인'}</button>
                <button type="button" disabled={busy} onClick={() => setRevising(true)} className={BTN_SUB}>고치기</button>
                <button type="button" disabled={busy} onClick={() => { if (window.confirm('이 계획서를 반려하고 일을 끝낼까요?')) void run(decideJob(job.id, detail.planVersion, 'reject')) }} className={BTN_BAD}>반려</button>
              </div>
            )}
          </div>
        ) : null}

        {job.stage === 'failed' || job.stage === 'stopped' ? (
          <div className="rounded-xl bg-[#f1f5f9] px-3 py-3 text-[14.5px] text-[#334155]">
            <p>{job.error || '멈춘 이유가 기록되지 않았습니다.'}</p>
            {job.stage === 'failed' ? <button type="button" disabled={busy} onClick={() => void run(retryJob(job.id))} className={`${BTN_MAIN} mt-3`}>{busy ? '다시 시작하는 중' : '멈춘 곳부터 다시 하기'}</button> : null}
          </div>
        ) : null}

        {job.stage === 'working' && job.track === 'dev' ? (
          <div className="rounded-xl bg-[#f1f5f9] px-3 py-3 text-[14.5px] text-[#334155]">
            <p>계획서가 개발 요청함에 등록되어 있습니다. 개발이 끝나 요청함에서 완료로 바꾸면 이 일도 완료됩니다.</p>
            {canOpenDevRequests ? <button type="button" onClick={onOpenDevRequests} className={`${BTN_SUB} mt-3`}>개발 요청함 열기</button> : null}
          </div>
        ) : null}

        {!finished && !asking && !approving && job.track !== 'dev' && detail ? (
          <p className="flex items-center gap-2 rounded-xl bg-[#e0f2fe] px-3 py-2.5 text-[14.5px] font-bold text-[#075985]">
            <Loader2 aria-hidden className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none" />
            <span>{job.currentAgent ? `${agentOf(job.currentAgent)?.name ?? '담당'}: ` : ''}{job.currentNote || '차례를 기다리고 있습니다'}. 화면을 닫아도 계속됩니다.</span>
          </p>
        ) : null}

        {job.stage === 'done' && detail?.result ? (
          <div>
            <MessageBody text={detail.result} />
            <button type="button" onClick={() => void copy(detail.result ?? '')} className={`${BTN_SUB} mt-3`}>{copied ? <Check aria-hidden className="h-4 w-4" /> : <Copy aria-hidden className="h-4 w-4" />}{copied ? '복사했습니다' : '결과 복사'}</button>
          </div>
        ) : null}

        {detail ? (
          <div>
            <Fold title="지나온 길" open>
              <ol className="space-y-1.5 text-[14px] text-[#334155]">
                {events.map((e, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="w-[84px] shrink-0 tabular-nums text-[#64748b]">{when(e.at)}</span>
                    <span className="min-w-0">
                      {e.kind === 'stage' ? <b className="font-extrabold text-[#0e1e3a]">{STAGE_LABEL[e.stage] ?? e.stage}</b> : <>{agentOf(e.agent ?? '')?.name ?? '담당'} 작업 끝</>}
                      {e.note ? <span className="text-[#475569]"> {e.note}</span> : null}
                    </span>
                  </li>
                ))}
              </ol>
            </Fold>
            {detail.qa.length ? (
              <Fold title={`주고받은 질문 ${detail.qa.length}개`}>
                <dl className="space-y-2 text-[14px]">{detail.qa.map((x, i) => <div key={i}><dt className="font-bold text-[#0e1e3a]">{x.q}</dt><dd className="text-[#334155]">{x.a}{x.recommended ? ' (추천값)' : ''}</dd></div>)}</dl>
              </Fold>
            ) : null}
            {detail.plan && !approving ? <Fold title="결재한 계획서"><MessageBody text={detail.plan} /></Fold> : null}
            {outputs.map((s, i) => <Fold key={i} title={`${agentOf(s.agent)?.name ?? s.agent} 결과`}><MessageBody text={s.output ?? ''} /></Fold>)}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#e2e8f0] pt-3 text-[13.5px] text-[#64748b]">
              <span>이 일에 쓴 AI 비용 {detail.costEstimated ? '약 ' : ''}{detail.costUsd.toFixed(2)}달러</span>
              {!finished ? <button type="button" disabled={busy} onClick={() => { if (window.confirm('이 일을 멈출까요? 멈춘 일은 이어서 할 수 없습니다.')) void run(stopJob(job.id)) }} className={BTN_BAD}>이 일 멈추기</button> : null}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}
